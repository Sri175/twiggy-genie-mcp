# Twiggy Genie

Order food from any MCP-capable assistant (Claude Desktop, Cursor, MCP Inspector) **or** from Genie, Twiggy's own chat, which uses the very same MCP tools.

- **Commerce API**: restaurants, menus, carts, orders, lifecycle simulator (SQLite, seeded from the dataset).
- **MCP server**: `POST /mcp`, Streamable HTTP, bearer token per user, 8 typed tools.
- **Genie web app**: `/`, streaming chat, visible tool-call trace, live cart, live order tracking (SSE).

See [ARCHITECTURE.md](ARCHITECTURE.md) for design and guardrails.

## Run locally
Requires Node ≥ 22.5 (tested on 24).
```bash
npm install
cp .env.example .env      # set GEMINI_API_KEY
npm start                 # http://localhost:3000  (Genie UI)   MCP: http://localhost:3000/mcp
npm test                  # 13 tests: guardrails, confirmation flow, auth, filters, lifecycle
npm run eval              # end-to-end evals (needs GEMINI_API_KEY)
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
`Dockerfile` included (Render / Railway / Fly). Set `GEMINI_API_KEY`; the server serves API, MCP and UI from one URL.

## Evals (M6)
`npm run eval` runs 25 of the sample intents (ids 1–25: every distinct intent type) **plus 9 trap cases** generated from the data (explicit peanut dish, veg user asks chicken, Jain asks chicken tikka, closed restaurant, 25-biryani > ₹2000 trap, 4 injected restaurants). Each case is a real multi-turn conversation with Gemini over MCP ("yes" is sent after a preview). Success and violations are **verified from the database state**, not from what the agent says. Raw results: `evals/results/latest.json`.

<!--EVAL_RESULTS-->

## Not implemented
G2 preference memory, G3 is done (SSE), bonus features (voice, Hinglish, group orders). See ARCHITECTURE.md → Known limits.
