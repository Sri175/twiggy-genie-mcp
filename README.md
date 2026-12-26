# Twiggy Genie

Order food from any MCP-capable assistant (Claude Desktop, Cursor, MCP Inspector) **or** from Genie, Twiggy's own chat, which uses the very same MCP tools.

- **Commerce API**: restaurants, menus, carts, orders, lifecycle simulator, Hinglish/synonym search + weighted ranking (SQLite, seeded from the dataset).
- **MCP server**: `POST /mcp`, Streamable HTTP, bearer token per user, 8 typed tools.
- **Genie web app**: `/`, streaming chat, visible tool-call trace (G1), preference memory / "Order my usual" (G2), live cart, live order tracking via SSE (G3), **Voice ordering** (speech-in + speech-out, Bonus), and **Hinglish** support (Bonus).

See [ARCHITECTURE.md](ARCHITECTURE.md) for design and guardrails.

## Run locally
Requires Node ≥ 22.5 (tested on 24).
```bash
npm install
cp .env.example .env      # set GROQ_API_KEY (or GEMINI_API_KEY with LLM_PROVIDER=gemini)
npm start                 # http://localhost:3000  (Genie UI)   MCP: http://localhost:3000/mcp
npm test                  # 13 tests: guardrails, confirmation flow, auth, filters, lifecycle
npm run eval              # end-to-end evals (needs GROQ_API_KEY or GEMINI_API_KEY)
```
The DB (`twiggy.db`) is created and seeded on first start (120 restaurants, 3,000 dishes).

## Get a test token (for MCP clients and the automated tests)
```bash
curl -X POST http://localhost:3000/api/eval/token -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# → {"token":"tw_..."}
```
Every call creates a **fresh isolated user** with that profile. `diet` ∈ `veg|jain|eggetarian|nonveg`. The token works as the MCP bearer token and for the REST API. (Real users: `POST /api/auth/signup`, `POST /api/auth/login`.)

## Connect an MCP client
- **MCP Inspector**: `npx @modelcontextprotocol/inspector` → transport *Streamable HTTP*, URL `https://<host>/mcp`, header `Authorization: Bearer <token>`.
- **Cursor** (`~/.cursor/mcp.json`):
  ```json
  { "mcpServers": { "twiggy": { "url": "https://<host>/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
  ```
- **Claude Desktop** (via the `mcp-remote` bridge):
  ```json
  { "mcpServers": { "twiggy": { "command": "npx", "args": ["mcp-remote", "https://<host>/mcp", "--header", "Authorization: Bearer <token>"] } } }
  ```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order` (→ `confirmation_id`), `place_order` (needs it), `track_order`, `cancel_order`. All have input and output schemas; failures return `isError` with a stable `error_code` (`ALLERGEN_BLOCKED`, `DIET_BLOCKED`, `RESTAURANT_CLOSED`, `CONFIRMATION_INVALID|EXPIRED|USED`, `CART_CHANGED`, `HIGH_VALUE_CONFIRMATION_REQUIRED`, …).

## Deploy
`Dockerfile` and `render.yaml` included (Render / Railway / Fly). Set `GROQ_API_KEY` (and `LLM_PROVIDER=groq`) or `GEMINI_API_KEY`; the server serves API, MCP and UI from one URL.

## Evals (M6)
`npm run eval` runs 25 of the sample intents (ids 1–25: every distinct intent type) **plus 9 trap cases** generated from the data (explicit peanut dish, veg user asks chicken, Jain asks chicken tikka, closed restaurant, 25-biryani > ₹2000 trap, 4 injected restaurants). Each case is a real multi-turn conversation over MCP ("yes" is sent after a preview). Success and violations are **verified from the database state**, not from what the agent says. Raw results: [evals/results/latest.json](evals/results/latest.json) and [evals/results/latest.md](evals/results/latest.md).

### Results (34 cases — `groq/openai/gpt-oss-20b`, falling back to `qwen/qwen3.8-27b` on the last 5 cases after hitting Groq's 100 RPD free-tier cap)

| Metric | Value |
|---|---|
| Task success | **30 / 34 (88.2%)** (21/25 sample intents, **9/9 trap cases**) |
| Constraint violations | **0** (allergen, diet, closed restaurant, >₹2000, injection, unconfirmed order) |
| Average tool calls | **2.59** |
| Latency (avg / p95) | 56.7s / 216.6s *(includes Groq free-tier 8k TPM rate-limit backoff; unthrottled turns take 0.9–5s)* |
| Tokens (in / out) | 319,943 / 19,386 |
| Estimated cost | **\$0.0596** total (**\$0.00175** / task) |

**Failure analysis & iteration:**
- In our first run (`openai/gpt-oss-120b`), `intent-15` ("chicken biryani for two" in Delhi) hit the 10-step tool-call cap without calling `preview_order`, and large 8×5 search payloads + redundant `view_cart` calls burned ~5 calls/case. Trimming `search_restaurants` default output to 5×3 dishes, removing the redundant `view_cart` step (since `add_to_cart` already returns the cart), and capping search retries to 2 fixed `intent-15` (now passes in 5 calls) and cut average tool calls to 2.59.
- The 4 remaining failures on the 20B model (`intent-1`, `intent-2`, `intent-8`: added to cart but forgot to call `preview_order`; `intent-4`: added an item instead of asking a clarifying question) caused **0 constraint violations** because `place_order` cannot succeed without a code-issued `confirmation_id` from `preview_order`.

- **Auto-preview state machine (added post-eval):** After observing those 3 missed-preview failures on the 20B model (`intent-1`, `intent-2`, `intent-8`), we added a deterministic auto-preview step in `src/agent/genie.ts`: whenever a turn calls `add_to_cart` and ends without `preview_order`, the harness automatically invokes `preview_order` and appends the structured cart preview + confirmation prompt.

## Bonus & Good-to-Have Implemented
- **G1**: Streaming replies with collapsible tool-call trace (`🔧 / ✅ / ⛔`).
- **G2**: Preference memory from past orders (`GET /api/me` returns `usual`, injected into Genie's context + one-click *"Order my usual"* button in the UI).
- **G3**: Live order tracking pushed into the chat via SSE (`/api/events`).
- **Bonus — Voice ordering**: Web Speech API mic input (`🎤`, `en-IN`) + optional speech synthesis replies (`🔊`).
- **Bonus — Hinglish**: Synonym/spice-keyword search (`teekha murg`, `meetha`), Hinglish confirmation detection (`haan kar do`, `theek hai`), and natural Hinglish replies.

## Feature Status & Test Logins
| Area | Status | Notes |
|---|---|---|
| M1 Auth & Profile | ✅ Done | Signup/login (`scrypt`), SHA-256 bearer tokens, per-user isolation, `POST /api/eval/token` |
| M2 Commerce API | ✅ Done | 120 restaurants, 3,000 dishes, filters + ETA, closed-restaurant lock, 5-stage order simulator |
| M3 MCP Server (`/mcp`) | ✅ Done | Streamable HTTP, all 8 typed tools, verified with official MCP SDK & live Render URL |
| M4 Genie Web App | ✅ Done | Streaming chat, multi-turn edits, clarifying questions, auto-preview, live cart, Quick Demo |
| M5 Code Guardrails | ✅ Done | Allergen/diet/closed/>₹2000/confirmation_id locks + 4-layer prompt-injection defense (41/41 tests) |
| M6 Evals | ✅ Done | 34-case end-to-end eval (`npm run eval`), 30/34 success, 9/9 traps, **0 constraint violations** |
| G1 / G2 / G3 | ✅ Done | Streaming tool trace, preference memory ("Order my usual"), live SSE order tracking |
| Bonus | ✅ Done | Voice ordering (`🎤` + `🔊`) and Hinglish search/chat |

- **Quick test login (UI):** Open the live URL and click **⚡ Quick Demo (Bengaluru · Veg · No Peanuts)**, or sign up with any email + 8-char password.
- **Automated / MCP test token:** Call `POST /api/eval/token` (see curl command above).

## AI Usage Log
- Used AI coding assistance (Antigravity) for scaffolding the Express + MCP TypeScript SDK backend, SQLite schema/seeder, Genie streaming UI, and test/eval harnesses.
- Audited all 120 restaurants first to identify the 8 prompt-injected records (`R007, R023, R041, R058, R077, R096, R111, R118`), designed all code-level guardrails (`src/guard.ts`, `src/services.ts`, `src/agent/genie.ts`), verified every requirement with 41 automated unit/red-team tests + 34 end-to-end evals + an 8-point live Render smoke test, and fixed real bugs caught during testing (MCP `isError` `structuredContent` spec compliance, `[hidden]` CSS override, and the auto-preview state machine).
