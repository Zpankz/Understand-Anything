#!/usr/bin/env node
import { resolve } from "node:path";
import { runGraphPipeline, type GraphPipelineOptions } from "./pipeline.js";
import type { Provider } from "./llm.js";

interface ParsedArgs {
  src?: string;
  out?: string;
  name?: string;
  description?: string;
  kind?: "knowledge" | "codebase";
  enrich?: boolean;
  provider?: Provider;
  model?: string;
  concurrency?: number;
  maxChunks?: number;
  help?: boolean;
}

function parseArgs(argv: string[]): ParsedArgs {
  const out: ParsedArgs = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--src": out.src = argv[++i]; break;
      case "--out": out.out = argv[++i]; break;
      case "--name": out.name = argv[++i]; break;
      case "--description": out.description = argv[++i]; break;
      case "--kind": out.kind = argv[++i] as ParsedArgs["kind"]; break;
      case "--enrich": out.enrich = true; break;
      case "--no-enrich": out.enrich = false; break;
      case "--provider": out.provider = argv[++i] as Provider; break;
      case "--model": out.model = argv[++i]; break;
      case "--concurrency": out.concurrency = parseInt(argv[++i], 10); break;
      case "--max-chunks": out.maxChunks = parseInt(argv[++i], 10); break;
      case "-h":
      case "--help": out.help = true; break;
    }
  }
  return out;
}

function usage() {
  console.log(`ua-graph — headless knowledge-graph generator

Usage:
  ua-graph --src <dir> --out <file> --name "<project>" [options]

Required:
  --src <dir>           Directory to analyse (markdown + html)
  --out <file>          Output knowledge-graph.json path
  --name "<project>"    Project name written into graph.project.name

Optional:
  --description <text>  Project description
  --kind <k>            "knowledge" (default) | "codebase"
  --enrich              Run LLM enrichment on top of the structural graph
  --no-enrich           Structural-only (default)
  --provider <p>        "anthropic" (default) | "openai"
  --model <id>          LLM model id (default per provider)
  --concurrency <n>     Parallel chunks during enrichment (default 4)
  --max-chunks <n>      Cap total chunks (cost guardrail)
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.src || !args.out || !args.name) {
    usage();
    process.exit(args.help ? 0 : 2);
  }

  const opts: GraphPipelineOptions = {
    src: resolve(args.src!),
    out: resolve(args.out!),
    name: args.name!,
    description: args.description,
    kind: args.kind,
    enrich: !!args.enrich,
    provider: args.provider,
    model: args.model,
    concurrency: args.concurrency,
    maxChunks: args.maxChunks,
    onProgress(event) {
      switch (event.kind) {
        case "discover":
          console.error(`[discover] ${event.fileCount} files`);
          break;
        case "structural":
          console.error(`[structural] ${event.nodes} nodes, ${event.edges} edges`);
          break;
        case "enrich-start":
          console.error(`[enrich] ${event.chunks} chunks queued`);
          break;
        case "enrich-chunk":
          if ((event.index + 1) % 5 === 0 || event.index === event.total - 1) {
            console.error(`[enrich] ${event.index + 1}/${event.total}`);
          }
          break;
        case "enrich-error":
          console.error(`[enrich-error] ${event.doc}: ${event.error}`);
          break;
        case "merge":
          console.error(`[merge] ${event.nodes} nodes, ${event.edges} edges`);
          break;
        case "validate":
          console.error(`[validate] ${event.success ? "ok" : "FAIL"} (${event.issueCount} issues)`);
          break;
        case "save":
          console.error(`[save] ${event.path}`);
          break;
      }
    },
  };

  const result = await runGraphPipeline(opts);
  console.log(JSON.stringify({
    outputPath: result.outputPath,
    nodes: result.graph.nodes.length,
    edges: result.graph.edges.length,
    layers: result.graph.layers.length,
    valid: result.validation.success,
  }, null, 2));
  process.exit(result.validation.success ? 0 : 2);
}

main().catch((err) => {
  console.error("Fatal:", err instanceof Error ? err.stack : err);
  process.exit(1);
});
