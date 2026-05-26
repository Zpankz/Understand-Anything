import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative, extname } from "node:path";

export interface DiscoveredFile {
  absPath: string;
  relPath: string;
  ext: "md" | "html" | "htm";
  sizeBytes: number;
}

const DEFAULT_EXCLUDES = [
  ".git",
  "node_modules",
  ".understand-anything",
  ".next",
  "dist",
  "build",
  "admin",
];

function isExcluded(rel: string, excludes: string[]): boolean {
  const parts = rel.split("/");
  return parts.some((p) => excludes.includes(p));
}

export function discover(
  src: string,
  excludes: string[] = DEFAULT_EXCLUDES,
): DiscoveredFile[] {
  const out: DiscoveredFile[] = [];
  function walk(dir: string) {
    const rel = relative(src, dir);
    if (rel && isExcluded(rel, excludes)) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const abs = join(dir, name);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!st.isFile()) continue;
      const ext = extname(name).toLowerCase().replace(/^\./, "");
      if (ext !== "md" && ext !== "html" && ext !== "htm") continue;
      out.push({
        absPath: abs,
        relPath: relative(src, abs),
        ext: ext as "md" | "html" | "htm",
        sizeBytes: st.size,
      });
    }
  }
  walk(src);
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}

export function readFile(absPath: string): string {
  return readFileSync(absPath, "utf8");
}

export function exists(absPath: string): boolean {
  return existsSync(absPath);
}
