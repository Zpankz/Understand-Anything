/**
 * Provider-agnostic LLM call. Uses Anthropic by default (honours
 * `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY`), falls back to OpenAI if
 * `OPENAI_API_KEY` is set and the user passes `--provider openai`.
 *
 * Returns the *raw* text response; the caller is responsible for parsing JSON.
 */

export type Provider = "anthropic" | "openai";

export interface LlmCallArgs {
  provider: Provider;
  model: string;
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
}

export async function callLlm(args: LlmCallArgs): Promise<string> {
  if (args.provider === "anthropic") return callAnthropic(args);
  if (args.provider === "openai") return callOpenAI(args);
  throw new Error(`Unknown provider: ${args.provider}`);
}

async function callAnthropic(args: LlmCallArgs): Promise<string> {
  const base = process.env.ANTHROPIC_BASE_URL?.replace(/\/$/, "") ?? "https://api.anthropic.com";
  const key = process.env.ANTHROPIC_API_KEY ?? "";
  const url = `${base}/v1/messages`;
  const body = {
    model: args.model,
    max_tokens: args.maxTokens ?? 2048,
    temperature: args.temperature ?? 0.1,
    system: args.system,
    messages: [{ role: "user", content: args.user }],
  };
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      ...(key ? { "x-api-key": key } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Anthropic API ${res.status}: ${txt.slice(0, 500)}`);
  }
  const json = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
  const text = (json.content ?? [])
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("");
  return text;
}

async function callOpenAI(args: LlmCallArgs): Promise<string> {
  const key = process.env.OPENAI_API_KEY ?? "";
  if (!key) throw new Error("OPENAI_API_KEY is required for the openai provider");
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: args.model,
      temperature: args.temperature ?? 0.1,
      max_tokens: args.maxTokens ?? 2048,
      messages: [
        { role: "system", content: args.system },
        { role: "user", content: args.user },
      ],
    }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`OpenAI API ${res.status}: ${txt.slice(0, 500)}`);
  }
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return json.choices?.[0]?.message?.content ?? "";
}

/**
 * Extract the first valid JSON object from a model response, tolerating
 * markdown fences or stray prose.
 */
export function extractJsonObject(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced ? fenced[1] : raw;
  // Find first { ... } block by balanced braces.
  const start = candidate.indexOf("{");
  if (start < 0) throw new Error("No JSON object found in response");
  let depth = 0;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        const slice = candidate.slice(start, i + 1);
        return JSON.parse(slice);
      }
    }
  }
  throw new Error("Unterminated JSON object in response");
}
