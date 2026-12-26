import type { Express, Request, Response } from "express";
import { GenieSession } from "./genie.js";

const sessions = new Map<string, GenieSession>();
export function getSession(token: string, port: number | string): GenieSession {
  let s = sessions.get(token);
  if (!s) { s = new GenieSession(token, `http://127.0.0.1:${port}/mcp`); sessions.set(token, s); }
  return s;
}

export function registerChat(app: Express, auth: (q: Request, r: Response, n: () => void) => void) {
  app.post("/api/chat", auth, async (req, res) => {
    const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? String(req.query.token);
    const message = String(req.body?.message ?? "").slice(0, 2000);
    if (!message.trim()) { res.status(400).json({ error_code: "EMPTY", message: "message required" }); return; }
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" }).flushHeaders();
    const emit = (e: Record<string, unknown>) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(e)}\n\n`); };
    const ac = new AbortController(); res.on("close", () => ac.abort());
    try {
      const port = req.socket.localPort ?? process.env.PORT ?? 3000;
      await getSession(token, port).runTurn(message, emit, ac.signal);
    } catch (e) {
      console.error("[chat]", e); emit({ type: "error", message: String((e as Error).message ?? e).slice(0, 300) });
    }
    res.end();
  });
  app.post("/api/chat/reset", auth, (req, res) => {
    const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? "";
    sessions.get(token)?.close().catch(() => {}); sessions.delete(token); res.json({ ok: true });
  });
}
