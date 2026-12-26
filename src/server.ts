import express, { NextFunction, Request, Response } from "express";
import path from "node:path";
import * as S from "./services.js";
import { bearer, mcpHandler } from "./mcp.js";
import { seed } from "./db.js";
import { registerChat } from "./agent/chat.js";
import { pathToFileURL } from "node:url";

seed();
export const app = express();
app.use(express.json({ limit: "1mb" }));
app.use((req, res, next) => { // permissive CORS: auth is bearer-token, not cookies
  res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization,content-type,mcp-session-id,mcp-protocol-version", "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS", "Access-Control-Expose-Headers": "mcp-session-id" });
  if (req.method === "OPTIONS") { res.sendStatus(204); return; }
  next();
});

type AuthedReq = Request & { user: S.User };
const wrap = (fn: (req: AuthedReq, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => {
  try { Promise.resolve(fn(req as AuthedReq, res)).catch(next); } catch (e) { next(e); }
};
const auth = (req: Request, res: Response, next: NextFunction) => {
  const u = S.userFromToken(bearer(req) ?? (typeof req.query.token === "string" ? req.query.token : undefined));
  if (!u) { res.status(401).json({ error_code: "UNAUTHORIZED", message: "missing or invalid bearer token" }); return; }
  (req as AuthedReq).user = u; next();
};

app.get("/health", (_q, r) => { r.json({ ok: true }); });

// --- auth & profile (M1)
app.post("/api/auth/signup", wrap((q, r) => { const { email, password, ...profile } = q.body ?? {}; r.status(201).json(S.signup(email, password, profile)); }));
app.post("/api/auth/login", wrap((q, r) => { r.json(S.login(q.body?.email, q.body?.password)); }));
app.get("/api/me", auth, wrap((q, r) => { r.json({ ...q.user, usual: S.getUserPreferences(q.user.id) }); }));
app.put("/api/me", auth, wrap((q, r) => { r.json(S.updateProfile(q.user, q.body ?? {})); }));

// --- mandatory eval contract
app.post("/api/eval/token", wrap((q, r) => { const { token } = S.createEvalUser(q.body ?? {}); r.json({ token }); }));

// --- commerce (M2): same service layer the MCP tools use
const num = (v: unknown) => (v === undefined || v === "" ? undefined : Number(v));
const bool = (v: unknown) => (v === undefined ? undefined : v === "true" || v === "1");
app.get("/api/restaurants", auth, wrap((q, r) => {
  const x = q.query;
  r.json(S.searchRestaurants(q.user, { query: x.query as string, cuisine: x.cuisine as string, city: x.city as string, veg_only: bool(x.veg_only), max_price: num(x.max_price), min_rating: num(x.min_rating), max_eta_minutes: num(x.max_eta_minutes), min_spice: num(x.min_spice), max_spice: num(x.max_spice), open_only: bool(x.open_only), limit: num(x.limit) }));
}));
app.get("/api/restaurants/:id/menu", auth, wrap((q, r) => { r.json(S.getMenu(q.user, { restaurant_id: String(q.params.id), max_price: num(q.query.max_price), include_blocked: bool(q.query.include_blocked) })); }));
app.get("/api/cart", auth, wrap((q, r) => { r.json(S.viewCart(q.user)); }));
app.post("/api/cart/items", auth, wrap((q, r) => { r.json(S.addToCart(q.user, q.body ?? {})); }));
app.post("/api/orders/preview", auth, wrap((q, r) => { r.json(S.previewOrder(q.user)); }));
app.post("/api/orders", auth, wrap((q, r) => { r.status(201).json(S.placeOrder(q.user, q.body ?? {})); }));
app.get("/api/orders", auth, wrap((q, r) => { r.json({ orders: S.listOrders(q.user) }); }));
app.get("/api/orders/:id", auth, wrap((q, r) => { r.json(S.trackOrder(q.user, String(q.params.id))); }));
app.post("/api/orders/:id/cancel", auth, wrap((q, r) => { r.json(S.cancelOrder(q.user, String(q.params.id))); }));

// --- live order updates (G3): SSE per user
app.get("/api/events", auth, (q, res) => {
  const user = (q as AuthedReq).user;
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" }).flushHeaders();
  const onOrder = (uid: string, order: unknown) => { if (uid === user.id) res.write(`event: order\ndata: ${JSON.stringify(order)}\n\n`); };
  S.bus.on("order", onOrder);
  const ka = setInterval(() => res.write(": ping\n\n"), 15000);
  res.on("close", () => { S.bus.off("order", onOrder); clearInterval(ka); });
});

// --- MCP endpoint (M3)
app.post("/mcp", mcpHandler);
app.get("/mcp", (_q, r) => { r.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed (stateless server): use POST" }, id: null }); });
app.delete("/mcp", (_q, r) => { r.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }); });

registerChat(app, auth as any);
app.use(express.static(path.resolve(process.cwd(), "web")));

app.use((err: unknown, _q: Request, res: Response, _n: NextFunction) => {
  if (err instanceof S.ServiceError) {
    const status = err.code.endsWith("NOT_FOUND") ? 404 : err.code === "BAD_CREDENTIALS" ? 401 : 400;
    res.status(status).json({ error_code: err.code, message: err.message }); return;
  }
  console.error(err); res.status(500).json({ error_code: "INTERNAL", message: "internal error" });
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  S.startSimulator();
  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, () => console.log(`Twiggy on :${port}  (MCP: /mcp, Genie: /)`));
}

