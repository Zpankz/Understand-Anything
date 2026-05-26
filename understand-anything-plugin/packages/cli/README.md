# @understand-anything/cli

Headless knowledge-graph generator. Walks a directory of Markdown / HTML
content and emits a `knowledge-graph.json` that conforms to
`@understand-anything/core`'s schema.

Designed for content-heavy repos (medical notes, wikis, runbooks) that the
in-IDE `/understand` skill doesn't handle as gracefully as it does code.

## Install + build

```bash
pnpm install
pnpm --filter @understand-anything/cli build
```

## Usage

```bash
node packages/cli/dist/bin.js \
  --src ../some-content-repo \
  --out ../some-content-repo/.understand-anything/knowledge-graph.json \
  --name "Some Content Repo" \
  --kind knowledge
```

### Structural-only (default)

No API calls. Walks every `*.md` / `*.html` / `*.htm` file, emits a
`document` node per file with a text excerpt embedded in
`knowledgeMeta.content`, parses markdown links for `contains` edges, and
groups by top-level folder into `topic` nodes and `Layer`s.

### LLM enrichment (opt-in)

```bash
node packages/cli/dist/bin.js --src ./repo --out ./repo/.understand-anything/knowledge-graph.json \
  --name "Repo" --enrich --provider anthropic --model claude-haiku-4-5 \
  --concurrency 4 --max-chunks 200
```

Adds `concept`, `claim`, `entity`, `topic`, `source`, `article` nodes and
`cites`, `contradicts`, `builds_on`, `exemplifies`, `categorized_under`,
`authored_by`, `documents`, `related`, `similar_to` edges by extracting
them from each chunk via an LLM. Output is validated and auto-fixed
against the core schema before being written.

Requires either `ANTHROPIC_API_KEY` (provider=anthropic, default) or
`OPENAI_API_KEY` (provider=openai). `ANTHROPIC_BASE_URL` is honoured.
