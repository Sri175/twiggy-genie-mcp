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

