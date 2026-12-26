// Minimal Gemini streaming client (REST). Kept dependency-free so the agent loop (and its guardrail gates) is fully ours.
export interface Part { text?: string; functionCall?: { name: string; args: Record<string, unknown> }; functionResponse?: { name: string; response: unknown }; thoughtSignature?: string }
export interface Content { role: "user" | "model"; parts: Part[] }
export interface Usage { input: number; output: number }
export interface FnDecl { name: string; description?: string; parametersJsonSchema?: unknown }

export const MODEL = process.env.GEMINI_MODEL ?? "gemini-2.5-flash";
// Public list price USD per 1M tokens for gemini-2.5-flash (used for the *estimated* cost in evals).
export const PRICE = { in: 0.3, out: 2.5 };

export async function* streamGemini(opts: { system: string; contents: Content[]; tools: FnDecl[]; signal?: AbortSignal }):
  AsyncGenerator<{ type: "text"; delta: string } | { type: "calls"; parts: Part[]; allParts: Part[] } | { type: "usage"; usage: Usage }> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: opts.system }] }, contents: opts.contents,
    tools: [{ functionDeclarations: opts.tools }], generationConfig: { temperature: 0.2 },
  });
  let res: Response | undefined;
  for (let attempt = 0; attempt < 7; attempt++) {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`, {
      method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key }, body, signal: opts.signal,
    });
    if (res.ok) break;
    if (![429, 500, 503].includes(res.status) || attempt === 6) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, Math.min(45000, 5000 * 2 ** attempt)));
  }
  const all: Part[] = []; const usage: Usage = { input: 0, output: 0 };
  const reader = res!.body!.getReader(); const dec = new TextDecoder(); let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const j = JSON.parse(line.slice(5));
      for (const p of (j.candidates?.[0]?.content?.parts ?? []) as Part[]) {
        all.push(p);
        if (p.text) yield { type: "text", delta: p.text };
      }
      if (j.usageMetadata) { usage.input = j.usageMetadata.promptTokenCount ?? usage.input; usage.output = (j.usageMetadata.candidatesTokenCount ?? 0) + (j.usageMetadata.thoughtsTokenCount ?? 0); }
    }
  }
  yield { type: "usage", usage };
  yield { type: "calls", parts: all.filter((p) => p.functionCall), allParts: all };
}


// ---------------- Groq (OpenAI-compatible) adapter: same event interface, history stays in Gemini Content format ----------------
export const PROVIDER = process.env.LLM_PROVIDER ?? (process.env.GROQ_API_KEY ? "groq" : "gemini");
export const GROQ_MODEL = process.env.GROQ_MODEL ?? "openai/gpt-oss-120b";
export const MODEL_NAME = PROVIDER === "groq" ? GROQ_MODEL : MODEL;
export const PRICES = PROVIDER === "groq" ? { in: 0.15, out: 0.6 } : PRICE; // USD / 1M tokens, public list prices (estimate)

function toOpenAI(system: string, contents: Content[]) {
  const msgs: any[] = [{ role: "system", content: system }];
  let n = 0; let pending: string[] = [];
  for (const c of contents) {
    if (c.role === "user") {
      const resp = c.parts.filter((p) => p.functionResponse);
      if (resp.length) for (const p of resp) msgs.push({ role: "tool", tool_call_id: pending.shift() ?? `call_x${n++}`, content: JSON.stringify(p.functionResponse!.response) });
      else msgs.push({ role: "user", content: c.parts.map((p) => p.text ?? "").join("") });
    } else {
      const calls = c.parts.filter((p) => p.functionCall);
      const text = c.parts.map((p) => p.text ?? "").join("");
      pending = calls.map(() => `call_${n++}`);
      const m: any = { role: "assistant", content: text || null };
      if (calls.length) m.tool_calls = calls.map((p, i) => ({ id: pending[i], type: "function", function: { name: p.functionCall!.name, arguments: JSON.stringify(p.functionCall!.args ?? {}) } }));
      msgs.push(m);
    }
  }
  return msgs;
}

const GROQ_FALLBACKS = ["openai/gpt-oss-20b", "qwen/qwen3.8-27b", "openai/gpt-oss-120b"];
const exhaustedModels = new Set<string>();
let activeGroqModel = GROQ_MODEL;

export async function* streamGroq(opts: { system: string; contents: Content[]; tools: FnDecl[]; signal?: AbortSignal }):
  AsyncGenerator<{ type: "text"; delta: string } | { type: "calls"; parts: Part[]; allParts: Part[] } | { type: "usage"; usage: Usage }> {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error("GROQ_API_KEY is not set");
  const makeBody = (model: string) => JSON.stringify({
    model, stream: true, stream_options: { include_usage: true }, temperature: 0.2, messages: toOpenAI(opts.system, opts.contents),
    tools: opts.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parametersJsonSchema } })),
  });
  let res: Response | undefined;
  for (let attempt = 0; attempt < 8; attempt++) {
    res = await fetch("https://api.groq.com/openai/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: makeBody(activeGroqModel), signal: opts.signal });
    if (res.ok) break;
    const errText = await res.text();
    if (res.status === 429 && /requests per day|tokens per day/i.test(errText)) {
      exhaustedModels.add(activeGroqModel);
      const next = GROQ_FALLBACKS.find((m) => !exhaustedModels.has(m));
      if (next) { console.warn(`[groq] ${activeGroqModel} daily quota hit; switching to ${next}`); activeGroqModel = next; continue; }
    }
    if (![429, 500, 502, 503].includes(res.status) || attempt === 7) throw new Error(`Groq ${res.status}: ${errText.slice(0, 300)}`);
    const ra = Number(res.headers.get("retry-after"));
    await new Promise((r) => setTimeout(r, Math.min(60000, ra > 0 ? ra * 1000 + 500 : 3000 * 2 ** attempt)));
  }
  let text = ""; const calls: Record<number, { name: string; args: string }> = {}; const usage: Usage = { input: 0, output: 0 };
  const reader = res!.body!.getReader(); const dec = new TextDecoder(); let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
      const j = JSON.parse(line.slice(5));
      const d = j.choices?.[0]?.delta;
      if (d?.content) { text += d.content; yield { type: "text", delta: d.content }; }
      for (const tc of d?.tool_calls ?? []) {
        const c = (calls[tc.index] ??= { name: "", args: "" });
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
      const u = j.usage ?? j.x_groq?.usage;
      if (u) { usage.input = u.prompt_tokens ?? usage.input; usage.output = u.completion_tokens ?? usage.output; }
    }
  }
  const fc: Part[] = Object.keys(calls).map(Number).sort((a, b) => a - b).map((k) => {
    let args: Record<string, unknown> = {}; try { args = calls[k].args ? JSON.parse(calls[k].args) : {}; } catch { /* malformed -> empty, tool will reject */ }
    return { functionCall: { name: calls[k].name, args } };
  });
  yield { type: "usage", usage };
  yield { type: "calls", parts: fc, allParts: [...(text ? [{ text }] : []), ...fc] };
}

export const streamLLM = PROVIDER === "groq" ? streamGroq : streamGemini;
