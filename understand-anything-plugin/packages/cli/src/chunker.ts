/**
 * Converts a Markdown or Word-exported HTML document into a sequence of clean
 * text chunks suitable for LLM extraction. Heading-aware where possible.
 */

export interface DocChunk {
  docRelPath: string;
  chunkIndex: number;
  headingPath: string[];
  text: string;
  /** rough token estimate (chars / 4) */
  tokenEst: number;
}

const MAX_CHUNK_CHARS = 8000; // ~2k tokens
const OVERLAP_CHARS = 800;    // ~200 tokens

function htmlToText(html: string): { text: string; headings: Array<{ level: number; text: string; offset: number }> } {
  // Strip the gnarly <style>, <script>, <head> blocks that Word HTML emits.
  let body = html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<head[\s\S]*?<\/head>/gi, " ");
  // Keep only inside <body> if present.
  const bodyMatch = body.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) body = bodyMatch[1];

  const headings: Array<{ level: number; text: string; offset: number }> = [];
  // Capture headings before stripping tags.
  const headingRegex = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi;
  let m: RegExpExecArray | null;
  let probe = body;
  while ((m = headingRegex.exec(probe)) !== null) {
    headings.push({
      level: parseInt(m[1], 10),
      text: m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
      offset: m.index,
    });
  }

  let text = body
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { text, headings };
}

function markdownToText(md: string): { text: string; headings: Array<{ level: number; text: string }> } {
  const lines = md.split(/\r?\n/);
  const headings: Array<{ level: number; text: string }> = [];
  for (const line of lines) {
    const m = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (m) headings.push({ level: m[1].length, text: m[2].trim() });
  }
  // Strip code fences and HTML, leave inline formatting in place.
  const text = md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
  return { text, headings };
}

function buildHeadingPath(
  cleanedText: string,
  headings: Array<{ level: number; text: string }>,
  windowStart: number,
): string[] {
  // Build a heading-path snapshot by scanning headings whose textual position
  // precedes the window start. Cheap heuristic — finds substring positions.
  const path: string[] = [];
  let cursor = 0;
  for (const h of headings) {
    const idx = cleanedText.indexOf(h.text, cursor);
    if (idx < 0 || idx > windowStart) break;
    while (path.length && path.length >= h.level) path.pop();
    path.push(h.text);
    cursor = idx + h.text.length;
  }
  return path;
}

export function chunkDocument(args: {
  docRelPath: string;
  raw: string;
  ext: "md" | "html" | "htm";
}): DocChunk[] {
  const { docRelPath, raw, ext } = args;
  let cleaned = "";
  let headings: Array<{ level: number; text: string }> = [];
  if (ext === "md") {
    const r = markdownToText(raw);
    cleaned = r.text;
    headings = r.headings;
  } else {
    const r = htmlToText(raw);
    cleaned = r.text;
    headings = r.headings.map((h) => ({ level: h.level, text: h.text }));
  }
  if (cleaned.length === 0) return [];

  const chunks: DocChunk[] = [];
  let start = 0;
  let idx = 0;
  while (start < cleaned.length) {
    const end = Math.min(cleaned.length, start + MAX_CHUNK_CHARS);
    // Try to break on a sentence boundary near the end.
    let breakAt = end;
    if (end < cleaned.length) {
      const tail = cleaned.slice(end - 200, end);
      const dot = tail.lastIndexOf(". ");
      if (dot > 50) breakAt = end - 200 + dot + 1;
    }
    const text = cleaned.slice(start, breakAt).trim();
    if (text.length > 50) {
      chunks.push({
        docRelPath,
        chunkIndex: idx++,
        headingPath: buildHeadingPath(cleaned, headings, start),
        text,
        tokenEst: Math.ceil(text.length / 4),
      });
    }
    if (breakAt >= cleaned.length) break;
    start = Math.max(breakAt - OVERLAP_CHARS, breakAt);
  }
  return chunks;
}

/**
 * Extract outgoing links from a Markdown index page so we can emit
 * `contains`/`documents` edges deterministically even without an LLM.
 *
 * Returns the *target* relative path (best effort) for each link.
 */
export function extractMarkdownLinks(raw: string): Array<{ text: string; href: string }> {
  const out: Array<{ text: string; href: string }> = [];
  const re = /\[([^\]]+)\]\(([^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const href = m[2].trim();
    if (/^https?:|^mailto:/i.test(href)) continue;
    out.push({ text: m[1].trim(), href });
  }
  return out;
}
