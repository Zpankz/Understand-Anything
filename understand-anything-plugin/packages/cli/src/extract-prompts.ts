import type { DocChunk } from "./chunker.js";

/**
 * Knowledge-mode extraction prompt. The LLM is restricted to the schema's
 * knowledge & semantic node/edge types so the merge step doesn't have to
 * coerce code-flavoured outputs.
 */
export function buildKnowledgeExtractionPrompt(args: {
  chunk: DocChunk;
  projectName: string;
  domainHint?: string;
}): { system: string; user: string } {
  const { chunk, projectName, domainHint } = args;
  const system =
    "You extract a knowledge graph from one chunk of a domain document. " +
    "Return STRICT JSON only — no prose, no markdown fences. " +
    "Allowed node types: document, article, concept, topic, claim, entity, source. " +
    "Allowed edge types: cites, contradicts, builds_on, exemplifies, " +
    "categorized_under, authored_by, documents, related, similar_to. " +
    "Every claim node MUST be a single declarative sentence that a fact-checker " +
    "could later verify. Every node MUST have a stable lowercase-hyphenated id " +
    "(e.g. 'concept:airway-management'). Edges reference node ids. " +
    "Be conservative: extract at most 12 nodes and 18 edges per chunk.";

  const user = JSON.stringify({
    project: projectName,
    domain: domainHint ?? "unspecified",
    document: chunk.docRelPath,
    headingPath: chunk.headingPath,
    chunkIndex: chunk.chunkIndex,
    instructions: [
      "Extract the most important concepts, entities, topics, and verifiable claims.",
      "Use the form `concept:slug` for concept ids, `claim:slug` for claims, etc.",
      "Connect related nodes with edges using the allowed edge types.",
      "Set every node's `complexity` to 'simple', 'moderate', or 'complex'.",
      "Set every edge's `direction` to 'forward' and `weight` between 0 and 1.",
      "Tag every node with 1-4 short topical tags drawn from the document headings.",
      "Output exactly: {\"nodes\":[...],\"edges\":[...]}",
    ],
    chunkText: chunk.text,
  }, null, 2);

  return { system, user };
}
