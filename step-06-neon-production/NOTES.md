Live `/mcp` URL: https://learn-mcp-step-06.zaeem-learn.workers.dev/mcp

# Step 06 notes

The `step-06` Neon branch was migrated from an empty parent, so it is not a data copy of step 5.

## Which check catches which bug

Run on the `test-step-06` branch, 4 December 2026. Each bug was planted, seen, then removed.

| Planted bug | Data matrix (Worker as `stockroom_connector`) | Query check (Worker as owner) | Real failure |
| --- | --- | --- | --- |
| 1. `WITH CHECK (true)` on `orders` | **Caught** | not run | `public.orders > writes no row for company B`: expected `'42501'`, got `undefined`, so the insert succeeded |
| 2. `list_orders` queries outside `forTenant` | **Caught** | not run | `list_orders {}`: expected 0 to be greater than 0 |
| 3. `get_sales_summary` has no `org_id` filter | **Not caught** (93 of 93 passed) | **Caught** (4 failed) | `month: expected 1823018760 to be 1819380` |

Why 3 gets past the matrix: row-level security still hides company B's rows from the connector, so the
answers stay right. The query check logs the Worker in as the owner, which bypasses row-level security,
so only the query's own filter is left.

## About FORCE ROW LEVEL SECURITY

`neondb_owner` has `BYPASSRLS`, so FORCE does not restrict it. FORCE is set for any other owner, and the
tests check only that the flag is on, not its effect.

## Intermittent database failures in tests

Some earlier runs had failed tool calls (`<tool> failed: Error`, no Postgres code) and one full run hung.

- **Parallel test files were not the cause:** `matrix` and `query-check` already ran one file at a time, and
  only one file in `db` uses the database. `db` now has `fileParallelism: false` too, as a guard.
- **Clean full run:** `npm test`, 4 December 2026, 142 of 142 passed in 11 minutes.
- **`Database connection error: TypeError` is not by itself a failure:** it appeared 158 times in that clean run.
- **Cause still unknown.** A guess, not tested: the 10 second limits in `src/db.ts` on a slow connection to
  Neon. One clean run does not show the failures are gone. Watch for them after deploying.

## Hyperdrive evidence

Cloudflare dashboard, Hyperdrive config `learn-mcp-step-06`, last 24 hours on 4 December 2026: 78 queries
(Transaction 43, Cache disabled 19, Uncacheable 16), cache Hit 0, Miss 0, Cached bytes 0 B, 0 errors,
query latency 34 ms, connection latency 39 ms.

The Worker has no `DATABASE_URL`, so every Neon query goes through the `HYPERDRIVE` binding as
`stockroom_connector`. Caching is off on purpose: the cache matches the query, not the transaction's
company setting, so one company could be served another company's cached rows.

## CPU on the free plan (10 ms limit)

`wrangler tail`, 4 December 2026, requests from Claude:

| Request | cpuTime (ms) |
| --- | --- |
| `server/discover` | 37, 20, 43 |
| `list_orders` | 45, 38, 64 |
| `get_sales_summary` | 58 |
| `create_order` | 54 |

All outcomes were `ok` and there was no error 1102. Step 5's sales tools took 29 to 83 ms, so Hyperdrive made
no visible difference. These are small samples and they are 4 to 6 times the 10 ms limit, so the risk is
accepted and documented here, not solved. Wall time was 0.6 to 1.4 s, which is mostly network wait.

## Known limits

- `create_order` has no idempotency key, so a retried call can create a second order.
- Any company member can create orders, and the order date is today in UTC.
- The `orders` table does not record who created an order.
- New orders do not reach the old spreadsheet table, so `compare_designs` will drift from the new schema.
