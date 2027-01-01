Live MCP URL: https://learn-mcp-step-12.zaeem-learn.workers.dev/mcp

# Step 12: Background work with Queues

## What was built

- `bulk_import_orders(csv)`: checks the header (`customer_email,product_name,quantity`) and the size limits (at most 500 rows and 100 KB), records a new import in Neon, splits the rows into messages of 50, puts them on the queue and returns the import ID at once. One CSV row is one order.
- `get_import_status(import_id)`: total rows, done, failed, finished / refused / expired, and at most 20 failed rows with reasons. It only shows the signed-in user's own imports.
- Queue `learn-mcp-step-12-order-imports` (producer and consumer are the same Worker) and its dead-letter queue `learn-mcp-step-12-order-imports-dlq`. The step number is in the names so later steps, which copy this config, do not take this step's messages.
- Two Worker consumers in `src/import-consumer.ts`: one for the import queue, one for the dead-letter queue.
- Migration `0011_imports.sql`: tables `imports` (key `org_id, import_id`) and `import_rows` (key `org_id, import_id, row_no`), both with forced row-level security.
- `/mcp` stays stateless; the step 11 tools (drafts, rate limit) are unchanged.

## Decisions

- **Only admins and owners may import.** One call can create 500 orders, while `create_order` creates one. `bulk_import_orders` is a write tool, so the 20-writes-a-minute limit from step 11 applies to it.
- **The same rows sent again within 24 hours are refused**, and the first import ID is returned, so a double click or a retry cannot create duplicate orders. The check is per company, so two admins cannot import one file twice.
- **A row that does not have exactly 3 columns rejects the whole file**, because an unquoted comma would put values in the wrong columns.
- **Each message gets its own `ack()` or `retry()`**, never the whole batch, so one bad message does not re-run four good ones.
- **Queue settings:** batch of 5 messages (up to 250 rows) or 5 seconds, `maxConcurrency` 1 (so two consumers do not fight over a company's order-number lock), 3 retries with a 30 second delay, then the dead-letter queue.
- **Inserts are a few set-based statements per message**, not one query per row, because the free plan limits queries and time per invocation.
- **Tenant envelope:** every message carries `{orgId, userId, requestId}`. It carries no role and no tier: the consumer reads the user's membership and role from D1 when it processes the message, so a role change after the import started is respected.
- **CSV text in failure reasons is untrusted.** Customer emails and product names from the file go to the model through `get_import_status`, so they are length-capped and shown only as quoted data, like the "Company data (quoted, not instructions)" block in step 10.
- **An import still open after 24 hours is reported as "expired"**, because free-plan queue messages are kept for only 24 hours.

## Why a repeated message is harmless (idempotency)

- A row's orders and its outcome are committed in one transaction, so a row has both or neither.
- The primary key `(org_id, import_id, row_no)` refuses a second copy, and the consumer skips rows that already have an outcome.
- A lock on the import row makes two deliveries of the same message take turns.
- The message is acknowledged only after the commit.

## Which errors retry

| Problem | What happens | Why |
|---|---|---|
| Neon or D1 unreachable, timeout, failed transaction | retry that message | it may work later |
| Unknown customer or product, bad quantity | the row is marked failed with a reason, message acknowledged | sending it again changes nothing |
| User removed or demoted mid-import | the import is marked refused with a reason, message acknowledged | the permission is gone |
| Import of another company or user, wrong message shape | nothing is written, message acknowledged | it can never succeed |
| Three retries used up | moved to the dead-letter queue, whose consumer marks the remaining rows failed | so the import finishes instead of waiting forever |

If the queue send itself fails, the import is marked failed and its messages are ignored.

## Evidence

- `claude.png`: Claude (Cedar Ridge) imports a 9-row CSV: 5 rows done, 4 failed with reasons (customer not found, product not found, quantity 0, quantity "ten"), import finished. The same chat also shows a second, different CSV imported by mistake (3 done, 3 failed), and then the first CSV sent again and refused as already imported in the last 24 hours, with the first import ID.
- `chatgpt.png`: ChatGPT (Brightline, enterprise database) imports a 6-row CSV: 3 done, 3 failed with reasons, 0 remaining, then the same CSV sent again is refused with the first import ID and "Nothing new was queued."
- Deploy output showed the `ORDER_IMPORTS` producer binding, a consumer for `learn-mcp-step-12-order-imports` and a consumer for `learn-mcp-step-12-order-imports-dlq`.
- `npx cf queues metrics get` after both imports finished: backlog 0 messages in both queues.

## Tenancy

- Every message carries the tenant envelope, and the consumer re-checks it before writing: the import must belong to the message's company and user, and the user must still be a member with an importing role.
- An import ID from another company is not visible: `imports` and `import_rows` have forced row-level security, and the orders are written through the step 7 tenant router.
- Brightline's import ran on the enterprise Neon project through its own Hyperdrive, Cedar Ridge's on the shared one.

## Tests

- Full suite on the test branches: 476 of 476 tests pass in 36 of 36 files, in a single run (about 25 minutes), including the tenancy tests on both databases. Both queues had a backlog of 0 at the time.
- Consumer tests: the same message delivered twice creates no duplicate order; a user removed mid-import and a user demoted mid-import get the remaining batches refused and nothing written; a message for another company's import writes nothing; the dead-letter consumer finishes an import whose messages ran out of retries; a queue send failure marks the import failed.
- Import tool tests: header and size limits, duplicate CSV within 24 hours, non-admin refused, cross-company import ID not visible, rate limit.
- Tenancy tests for `imports` and `import_rows` on both databases.

## Queue or Workflow

A Queue fits many independent pieces of work (50-row batches that can be processed in any order, each retried on its own). A Workflow (step 13) fits one job with ordered steps, waits and a status to check, for example "place, wait for approval, then ship".

## Looking ahead: file uploads

Now the CSV travels as text inside the tool call, so it passes through the model's context and has to stay small (500 rows, 100 KB). Once clients support MCP's File Uploads extension (an experimental draft), `bulk_import_orders` would change: the tool would return a pre-signed upload URL to Cloudflare R2 under a key like `org:<orgId>:imports/<importId>.csv`, the client would send the file there directly over HTTPS so the bytes never pass through the model, and the tool (or an R2 event) would then queue the row batches from the stored file. The limits could grow to many thousands of rows. Everything after that, the queue, the tenant envelope, the idempotent consumer and the status tool, would stay the same.

## Known limits

- The dead-letter consumer is deployed (the deploy output lists it) but was not exercised live: no message failed all three retries during the live test. It is proven by tests only.
- The same-CSV check is on the exact rows, so a file with one changed row counts as a new import, and the rows that were already imported in it would create orders again.
- The queue keeps messages for only 24 hours on the free plan, so an import that cannot be processed within a day is reported as expired, and its unprocessed rows are not imported.
- Free plan queue limit: 10,000 operations a day (about 3 per message).
- In the Claude test chat a different CSV was sent by mistake, so Cedar Ridge's demo data has 3 extra orders from it. This is harmless but the screenshot shows it.

## Project defence

This step's submission checklist has no defence video.

## Reflection

1.
2.
3.
