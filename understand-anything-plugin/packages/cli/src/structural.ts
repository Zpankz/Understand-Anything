/**
 * Builds a deterministic seed graph directly from filenames + markdown
 * link structure. This gives every knowledge-graph guaranteed coverage of
 * every document, even before any LLM enrichment runs, and is the source of
 * the `documents` / `contains` edges between index pages and their targets.
 */

import { dirname, basename, join, posix, extname } from "node:path";
import type { GraphNode, GraphEdge } from "@understand-anything/core/types";
import type { DiscoveredFile } from "./discover.js";
import { extractMarkdownLinks, chunkDocument } from "./chunker.js";
import { readFile } from "./discover.js";

/** Maximum characters of document text embedded into knowledgeMeta.content. */
const CONTENT_EXCERPT_CHARS = 1200;

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function humanTitle(relPath: string): string {
  const base = basename(relPath).replace(/\.(md|html?|htm)$/i, "");
  return base.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function tagsFromPath(relPath: string): string[] {
  const parts = relPath.split(/[\\/]/).slice(0, -1);
  return parts.map((p) => p.toLowerCase()).slice(0, 4);
}

function summaryFromTitle(title: string, relPath: string): string {
  const tags = tagsFromPath(relPath).join(" / ");
  return tags
    ? `${title} — section: ${tags}`
    : title;
}

export interface StructuralResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** map from rel path → node id, used by the LLM-enrichment phase to wire
   * its concept/claim nodes to the document they came from. */
  pathToId: Map<string, string>;
}

export function buildStructuralGraph(files: DiscoveredFile[]): StructuralResult {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const pathToId = new Map<string, string>();

  for (const f of files) {
    const title = humanTitle(f.relPath);
    const id = `document:${slug(f.relPath.replace(/\.(md|html?|htm)$/i, ""))}`;
    pathToId.set(f.relPath, id);

    // Embed a compact text excerpt so retrieval / grounding can work without
    // re-reading the underlying file at runtime.
    let excerpt = "";
    try {
      const raw = readFile(f.absPath);
      const chunks = chunkDocument({ docRelPath: f.relPath, raw, ext: f.ext });
      excerpt = chunks
        .slice(0, 2)
        .map((c) => c.text)
        .join("\n")
        .slice(0, CONTENT_EXCERPT_CHARS);
    } catch {
      excerpt = "";
    }

    const summary = excerpt
      ? excerpt.slice(0, 280).replace(/\s+/g, " ").trim()
      : summaryFromTitle(title, f.relPath);

    nodes.push({
      id,
      type: "document",
      name: title,
      filePath: f.relPath,
      summary,
      tags: tagsFromPath(f.relPath),
      complexity: "moderate",
      knowledgeMeta: excerpt ? { content: excerpt } : undefined,
    });
  }

  // Markdown index pages: for each `[label](href)` link, emit a `contains` edge
  // from the index document to the linked document if the link resolves.
  for (const f of files) {
    if (f.ext !== "md") continue;
    let raw: string;
    try {
      raw = readFile(f.absPath);
    } catch {
      continue;
    }
    const links = extractMarkdownLinks(raw);
    if (!links.length) continue;
    const fromId = pathToId.get(f.relPath);
    if (!fromId) continue;
    const base = dirname(f.relPath);
    for (const { href, text } of links) {
      // Resolve relative href.
      let target = href.split("#")[0];
      if (!target) continue;
      target = posix.normalize(join(base, target));
      // Allow direct path or path with default extension swap.
      const candidates = [
        target,
        target.endsWith(".htm") ? target.replace(/\.htm$/, ".html") : null,
        target.endsWith(".html") ? target.replace(/\.html$/, ".htm") : null,
      ].filter(Boolean) as string[];
      const toId = candidates.map((c) => pathToId.get(c)).find(Boolean);
      if (!toId || toId === fromId) continue;
      edges.push({
        source: fromId,
        target: toId,
        type: "contains",
        direction: "forward",
        description: text || undefined,
        weight: 0.6,
      });
    }
  }

  // Add `categorized_under` from every document to a synthetic topic node for
  // its top-level folder, so retrieval can fall back to category-level matches.
  // Skip "folders" that are actually single root files (e.g. README.md, index.md).
  const topicMembers = new Map<string, string[]>();
  const topicSource = new Map<string, string>();
  for (const f of files) {
    const segments = f.relPath.split(/[\\/]/);
    if (segments.length < 2) continue; // root-level file → no topic
    const top = segments[0];
    if (!top) continue;
    const tid = `topic:${slug(top)}`;
    topicSource.set(tid, top);
    const docId = pathToId.get(f.relPath);
    if (!docId) continue;
    const arr = topicMembers.get(tid) ?? [];
    arr.push(docId);
    topicMembers.set(tid, arr);
  }
  for (const [tid, docIds] of topicMembers) {
    const top = topicSource.get(tid)!;
    nodes.push({
      id: tid,
      type: "topic",
      name: top.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      summary: `Top-level topic: ${top}`,
      tags: [top.toLowerCase()],
      complexity: "simple",
    });
    for (const docId of docIds) {
      edges.push({
        source: docId,
        target: tid,
        type: "categorized_under",
        direction: "forward",
        weight: 0.7,
      });
    }
  }

  return { nodes, edges, pathToId };
}

export { slug, humanTitle, tagsFromPath };
