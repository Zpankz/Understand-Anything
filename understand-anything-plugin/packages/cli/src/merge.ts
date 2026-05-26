import type { GraphNode, GraphEdge, Layer, KnowledgeGraph } from "@understand-anything/core/types";

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "node";
}

function canonicalId(raw: string): string {
  // Already namespaced (e.g. "concept:foo") — keep namespace, slugify rest.
  const m = /^([a-z]+):(.+)$/i.exec(raw);
  if (m) return `${m[1].toLowerCase()}:${slugify(m[2])}`;
  return slugify(raw);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = new Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[n];
}

function similarity(a: string, b: string): number {
  const d = levenshtein(a, b);
  const m = Math.max(a.length, b.length);
  return m === 0 ? 1 : 1 - d / m;
}

export interface MergeResult {
  graph: KnowledgeGraph;
  remappedIds: Map<string, string>;
}

export function mergeGraphs(args: {
  projectName: string;
  description: string;
  kind: "knowledge" | "codebase";
  partials: Array<{ nodes: GraphNode[]; edges: GraphEdge[] }>;
  layerFolders?: string[];
}): MergeResult {
  const remappedIds = new Map<string, string>();
  const nodesById = new Map<string, GraphNode>();

  for (const p of args.partials) {
    for (const n of p.nodes) {
      const cid = canonicalId(n.id);
      remappedIds.set(n.id, cid);
      const existing = nodesById.get(cid);
      if (!existing) {
        nodesById.set(cid, { ...n, id: cid, tags: dedupeTags(n.tags ?? []) });
        continue;
      }
      // Merge tags and pick longer summary.
      existing.tags = dedupeTags([...(existing.tags ?? []), ...(n.tags ?? [])]);
      if ((n.summary?.length ?? 0) > (existing.summary?.length ?? 0)) {
        existing.summary = n.summary;
      }
    }
  }

  // Levenshtein-collapse concept/topic/claim nodes by name.
  const collapsible: Array<"concept" | "topic" | "claim"> = ["concept", "topic", "claim"];
  for (const type of collapsible) {
    const sameType = [...nodesById.values()].filter((n) => n.type === type);
    for (let i = 0; i < sameType.length; i++) {
      for (let j = i + 1; j < sameType.length; j++) {
        const a = sameType[i];
        const b = sameType[j];
        if (!nodesById.has(a.id) || !nodesById.has(b.id)) continue;
        if (similarity(a.name.toLowerCase(), b.name.toLowerCase()) >= 0.92) {
          // Merge b into a.
          a.tags = dedupeTags([...(a.tags ?? []), ...(b.tags ?? [])]);
          if ((b.summary?.length ?? 0) > (a.summary?.length ?? 0)) a.summary = b.summary;
          remappedIds.set(b.id, a.id);
          nodesById.delete(b.id);
        }
      }
    }
  }

  // Re-resolve every remap chain to its terminal id.
  for (const [from] of remappedIds) {
    let to = remappedIds.get(from)!;
    const seen = new Set<string>([from]);
    while (remappedIds.has(to) && !seen.has(to) && remappedIds.get(to) !== to) {
      seen.add(to);
      to = remappedIds.get(to)!;
    }
    remappedIds.set(from, to);
  }

  // Build edges with deduplication.
  const edgeKey = new Set<string>();
  const edges: GraphEdge[] = [];
  for (const p of args.partials) {
    for (const e of p.edges) {
      const s = remappedIds.get(e.source) ?? canonicalId(e.source);
      const t = remappedIds.get(e.target) ?? canonicalId(e.target);
      if (s === t) continue;
      if (!nodesById.has(s) || !nodesById.has(t)) continue;
      const key = `${s}|${t}|${e.type}`;
      if (edgeKey.has(key)) continue;
      edgeKey.add(key);
      edges.push({
        source: s,
        target: t,
        type: e.type,
        direction: (e.direction ?? "forward") as GraphEdge["direction"],
        description: e.description,
        weight: typeof e.weight === "number" ? clamp01(e.weight) : 0.5,
      });
    }
  }

  // Build layers per top-level folder (first segment of node.filePath).
  // Skip root-level files — they aren't real folders.
  const layers: Layer[] = [];
  const layerBuckets = new Map<string, string[]>();
  const nodes = [...nodesById.values()];
  for (const n of nodes) {
    const fp = n.filePath;
    if (!fp) continue;
    const segments = fp.split("/");
    if (segments.length < 2) continue;
    const top = segments[0];
    if (!top) continue;
    if (args.layerFolders && !args.layerFolders.includes(top)) continue;
    const arr = layerBuckets.get(top) ?? [];
    arr.push(n.id);
    layerBuckets.set(top, arr);
  }
  for (const [folder, ids] of layerBuckets) {
    layers.push({
      id: `layer:${folder}`,
      name: titleCase(folder),
      description: `Nodes derived from ${folder}/`,
      nodeIds: ids,
    });
  }

  const graph: KnowledgeGraph = {
    version: "1.0.0",
    kind: args.kind,
    project: {
      name: args.projectName,
      languages: [],
      frameworks: [],
      description: args.description,
      analyzedAt: new Date().toISOString(),
      gitCommitHash: "",
    },
    nodes,
    edges,
    layers,
    tour: [],
  };

  return { graph, remappedIds };
}

function dedupeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const v = t.trim().toLowerCase();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out.slice(0, 12);
}

function titleCase(s: string): string {
  return s.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

export { canonicalId, similarity };
