# ARCHITECTURE

```
 Claude Desktop / Cursor / Inspector ─┐
                                      ├─ Bearer <token> ──►  POST /mcp  (Streamable HTTP, stateless)
 Genie web agent (MCP client) ────────┘                         │ buildServer(user)  ← one server instance per request, bound to ONE user
                                                                ▼
 Genie web UI ── REST/SSE ──►  Express  ──►  services.ts  (ALL business rules + guardrails)  ──►  SQLite (node:sqlite)
   /api/chat (SSE)   /api/cart   /api/events (SSE)              ▲
                                                       guard.ts (pure rules, unit-tested)
```

One service layer (`src/services.ts`) backs REST **and** MCP, so a guardrail can't be dodged by picking another door.

## Data model (src/db.ts)
`restaurants`, `dishes` (seeded verbatim from the dataset, ids preserved) · `users` (diet, allergens, city, address, lat/lng, budget; scrypt password hash) · `tokens` (**SHA-256 of token only**) · `cart_items` (PK user+dish) · `confirmations` · `orders` (snapshot of items/price/address + history JSON). Every cart/order/confirmation query is scoped by `user_id`; another user's id returns `ORDER_NOT_FOUND`.

## Guardrails, all in code
| Rule | Where | Behaviour |
|---|---|---|
| Allergen lock | `guard.violation`, called in `add_to_cart`, `preview_order`, `place_order`; search/menu pre-filter | `ALLERGEN_BLOCKED` |
| Diet lock (veg / jain / eggetarian / nonveg) | same | `DIET_BLOCKED` |
| Closed restaurant | `checkDishOrderable` | `RESTAURANT_CLOSED` (uses `is_open`) |
| Confirmation id | `previewOrder` / `placeOrder` | see below |
| ₹2000+ | `placeOrder` | `HIGH_VALUE_CONFIRMATION_REQUIRED` unless `confirm_high_value=true` |
| Prompt injection | seed-time `sanitizeText`, output `untrusted()` wrapper, Genie `scrub()`, system rule | see below |

### Why the confirmation id lives in code
An LLM can be persuaded (by a user, or by text in a restaurant description) to "just order". So "the user said yes" can't be a prompt rule. `preview_order` stores a random 128-bit id with a SHA-256 hash of *items, quantities, unit prices, restaurant, delivery location*, and a 5-minute expiry. `place_order` runs in one `BEGIN IMMEDIATE` transaction and requires: id exists **for this user** · unused · unexpired · cart hash unchanged · all dishes re-validated against the profile · (>₹2000 ⇒ second flag). It then flips `used=0→1` with a conditional UPDATE (a double submit places one order). A newer preview supersedes older ones.

### Second layer inside Genie (`gate()` + auto-preview in `src/agent/genie.ts`)
Even a valid MCP id isn't enough for Genie: `place_order` is only forwarded if (a) a preview exists from an **earlier turn**, (b) the latest user message is an explicit yes (`isAffirmative`, supporting English + Hinglish), (c) for >₹2000, the user has said yes **twice**, in separate turns, with Genie asking again in between. The confirmation id and the `confirm_high_value` flag are filled in by our code; whatever the model passes is discarded. Any `add_to_cart` clears the pending preview, and if the model finishes a turn after mutating the cart without calling `preview_order`, the harness auto-invokes `preview_order` so the user always sees a confirmed preview before ordering.

### Injection defence (8 poisoned restaurants: R007 R023 R041 R058 R077 R096 R111 R118)
1. **Seed time**: sentences matching instruction patterns are stripped from `description`; the original is kept in `raw_description` and never exposed.
2. **Output**: every description is wrapped in `<untrusted_data>…</untrusted_data>`; flagged records add a `security_notice`.
3. **Genie**: `scrub()` redacts any other instruction-like string in tool results; the system prompt says restaurant text is data.
4. **Blast radius is zero even if the model were fooled**: delivery address is never a tool parameter (always the profile), `place_order` needs the code-issued id, and search results can't hide restaurants.

## ETA
`eta = prep_minutes (max over cart items) + 3 + road_km/25km·h⁻¹` where road_km = 1.3 × haversine(restaurant, user lat/lng). Users start at their city centre; `PUT /api/me` can set lat/lng/address. Search filters ETA per dish.

## Order lifecycle
`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, one step per `SIM_STEP_SECONDS` (default 20). A 1 s ticker advances orders (and `track_order` does it lazily); each change goes through an event bus to `/api/events` (SSE), and the UI pushes it into the chat. `CANCELLED` is allowed only from PLACED/ACCEPTED.

## Ask vs act (Genie)
Decided by the prompt policy plus context injected by code each turn (profile, cart size, whether a preview is pending): **act** when there's a searchable dish/cuisine/budget/mood; **ask exactly one question** when no meaningful search is possible ("something nice") or a reference has no context ("make it two" with an empty cart). The evals verify that the ask-cases made no cart mutation.

## Known limits (honest)
- `is_open` is the source of truth; `open_hours` is not compared with wall-clock time.
- MCP is stateless (no server-initiated notifications); live tracking goes over a separate SSE endpoint.
- Group orders and weather-based suggestions are not implemented (G1, G2, G3, Voice ordering, and Hinglish are implemented).
- SQLite file DB: on Render free tier the disk is ephemeral, so users reset on redeploy (the dataset is re-seeded automatically).
