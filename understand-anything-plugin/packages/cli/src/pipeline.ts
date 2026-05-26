import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import type { KnowledgeGraph, GraphNode, GraphEdge } from "@understand-anything/core/types";
import { validateGraph, sanitizeGraph, autoFixGraph } from "@understand-anything/core";
import { discover, readFile } from "./discover.js";
import { chunkDocument } from "./chunker.js";
import { buildStructuralGraph } from "./structural.js";
import { mergeGraphs } from "./merge.js";
import { buildKnowledgeExtractionPrompt } from "./extract-prompts.js";
import { callLlm, extractJsonObject, type Provider } from "./llm.js";

export interface GraphPipelineOptions {
  src: string;
  out: string;
  name: string;
  description?: string;
  kind?: "knowledge" | "codebase";
  /** When false (default), skip LLM enrichment and emit a structural-only graph. */
  enrich?: boolean;
  provider?: Provider;
  model?: string;
  concurrency?: number;
  /** Cap total chunks processed by the LLM (cost guardrail). */
  maxChunks?: number;
  /** Optional callback so the CLI can print progress without coupling to stdio. */
  onProgress?: (event: PipelineEvent) => void;
}

export type PipelineEvent =
  | { kind: "discover"; fileCount: number }
  | { kind: "structural"; nodes: number; edges: number }
  | { kind: "enrich-start"; chunks: number }
  | { kind: "enrich-chunk"; index: number; total: number; doc: string; nodes: number; edges: number }
  | { kind: "enrich-error"; doc: string; error: string }
  | { kind: "merge"; nodes: number; edges: number }
  | { kind: "validate"; success: boolean; issueCount: number }
  | { kind: "save"; path: string };

export interface PipelineResult {
  graph: KnowledgeGraph;
  outputPath: string;
  validation: { success: boolean; issues: unknown[] };
}

export async function runGraphPipeline(opts: GraphPipelineOptions): Promise<PipelineResult> {
  const kind = opts.kind ?? "knowledge";
  const provider: Provider = opts.provider ?? "anthropic";
  const model = opts.model ?? (provider === "anthropic" ? "claude-haiku-4-5" : "gpt-4o-mini");
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const onProgress = opts.onProgress ?? (() => {});

  // Phase 1 — discover.
  const files = discover(opts.src);
  onProgress({ kind: "discover", fileCount: files.length });
  if (files.length === 0) {
    throw new Error(`No markdown or html files found under ${opts.src}`);
  }

  // Phase 2 — structural seed graph (no LLM).
  const structural = buildStructuralGraph(files);
  onProgress({ kind: "structural", nodes: structural.nodes.length, edges: structural.edges.length });

  const partials: Array<{ nodes: GraphNode[]; edges: GraphEdge[] }> = [
    { nodes: structural.nodes, edges: structural.edges },
  ];

  // Phase 3 — LLM enrichment (optional).
  if (opts.enrich) {
    const allChunks = files.flatMap((f) => {
      try {
        const raw = readFile(f.absPath);
        return chunkDocument({ docRelPath: f.relPath, raw, ext: f.ext });
      } catch {
        return [];
      }
    });
    const limited = typeof opts.maxChunks === "number" ? allChunks.slice(0, opts.maxChunks) : allChunks;
    onProgress({ kind: "enrich-start", chunks: limited.length });

    const queue = [...limited];
    let inFlight = 0;
    let cursor = 0;
    await new Promise<void>((resolve) => {
      const pump = () => {
        while (inFlight < concurrency && queue.length > 0) {
          const chunk = queue.shift()!;
          const index = cursor++;
          inFlight++;
          (async () => {
            try {
              const { system, user } = buildKnowledgeExtractionPrompt({
                chunk,
                projectName: opts.name,
              });
              const raw = await callLlm({ provider, model, system, user, maxTokens: 1500 });
              const parsed = extractJsonObject(raw) as { nodes?: unknown[]; edges?: unknown[] };
              const nodes = sanitizeChunkNodes(parsed.nodes, chunk.docRelPath, structural.pathToId.get(chunk.docRelPath));
              const edges = sanitizeChunkEdges(parsed.edges);
              if (nodes.length || edges.length) {
                partials.push({ nodes, edges });
              }
              onProgress({
                kind: "enrich-chunk",
                index,
                total: limited.length,
                doc: chunk.docRelPath,
                nodes: nodes.length,
                edges: edges.length,
              });
            } catch (err) {
              onProgress({
                kind: "enrich-error",
                doc: chunk.docRelPath,
                error: err instanceof Error ? err.message : String(err),
              });
            } finally {
              inFlight--;
              if (queue.length === 0 && inFlight === 0) resolve();
              else pump();
            }
          })();
        }
      };
      pump();
    });
  }

  // Phase 4 — merge + validate + auto-fix.
  const layerFolders = uniqueTopFolders(files);
  let { graph } = mergeGraphs({
    projectName: opts.name,
    description: opts.description ?? `Knowledge graph for ${opts.name}`,
    kind,
    partials,
    layerFolders,
  });
  onProgress({ kind: "merge", nodes: graph.nodes.length, edges: graph.edges.length });

  const sanitized = sanitizeGraph(graph as unknown as Record<string, unknown>);
  const fixed = autoFixGraph(sanitized);
  graph = fixed.data as unknown as KnowledgeGraph;
  const validation = validateGraph(graph);
  onProgress({
    kind: "validate",
    success: validation.success,
    issueCount: validation.issues?.length ?? 0,
  });

  // Phase 5 — save.
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, JSON.stringify(graph, null, 2), "utf8");
  onProgress({ kind: "save", path: opts.out });

  if (!validation.success) {
    const errPath = opts.out + ".errors.json";
    writeFileSync(errPath, JSON.stringify(validation, null, 2), "utf8");
  }

  return {
    graph,
    outputPath: opts.out,
    validation: { success: validation.success, issues: validation.issues ?? [] },
  };
}

function uniqueTopFolders(files: { relPath: string }[]): string[] {
  const set = new Set<string>();
  for (const f of files) {
    const top = f.relPath.split(/[\\/]/)[0];
    if (top) set.add(top);
  }
  return [...set];
}

function sanitizeChunkNodes(
  rawNodes: unknown,
  docRelPath: string,
  docId: string | undefined,
): GraphNode[] {
  if (!Array.isArray(rawNodes)) return [];
  const out: GraphNode[] = [];
  for (const r of rawNodes) {
    if (!r || typeof r !== "object") continue;
    const n = r as Record<string, unknown>;
    const id = typeof n.id === "string" ? n.id : undefined;
    const name = typeof n.name === "string" ? n.name : undefined;
    const type = typeof n.type === "string" ? n.type : undefined;
    if (!id || !name || !type) continue;
    if (!ALLOWED_NODE_TYPES.has(type)) continue;
    const summary = typeof n.summary === "string" ? n.summary : name;
    const tags = Array.isArray(n.tags) ? n.tags.filter((t): t is string => typeof t === "string") : [];
    const complexity = (n.complexity as string) ?? "moderate";
    out.push({
      id,
      type: type as GraphNode["type"],
      name,
      summary,
      tags,
      complexity: ALLOWED_COMPLEXITY.has(complexity) ? (complexity as GraphNode["complexity"]) : "moderate",
      filePath: docRelPath,
      knowledgeMeta: docId ? { backlinks: [docId] } : undefined,
    });
  }
  return out;
}

function sanitizeChunkEdges(rawEdges: unknown): GraphEdge[] {
  if (!Array.isArray(rawEdges)) return [];
  const out: GraphEdge[] = [];
  for (const r of rawEdges) {
    if (!r || typeof r !== "object") continue;
    const e = r as Record<string, unknown>;
    const source = typeof e.source === "string" ? e.source : undefined;
    const target = typeof e.target === "string" ? e.target : undefined;
    const type = typeof e.type === "string" ? e.type : undefined;
    if (!source || !target || !type) continue;
    if (!ALLOWED_EDGE_TYPES.has(type)) continue;
    out.push({
      source,
      target,
      type: type as GraphEdge["type"],
      direction: "forward",
      description: typeof e.description === "string" ? e.description : undefined,
      weight: typeof e.weight === "number" ? Math.max(0, Math.min(1, e.weight)) : 0.5,
    });
  }
  return out;
}

const ALLOWED_NODE_TYPES = new Set([
  "document", "article", "concept", "topic", "claim", "entity", "source",
]);

const ALLOWED_EDGE_TYPES = new Set([
  "cites", "contradicts", "builds_on", "exemplifies", "categorized_under",
  "authored_by", "documents", "related", "similar_to", "contains",
]);

const ALLOWED_COMPLEXITY = new Set(["simple", "moderate", "complex"]);
