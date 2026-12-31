Live MCP URL: https://learn-mcp-step-11.zaeem-learn.workers.dev/mcp

# Step 11: Per-user state with Durable Objects

## What was built

- `UserState` Durable Object (`src/user-state.ts`), SQLite storage, bound as `USER_STATE` in `cloudflare.config.ts` (`exports.durableObject({ storage: "sqlite" })`). One object per signed-in user.
- Draft order tools: `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` (`src/draft-tools.ts`).
- Per-user rate limit inside the object: at most 20 write-tool calls per user per minute.
- Alarm that deletes a draft left unchanged for 24 hours.
- `/mcp` stays stateless: `createMcpHandler` builds a new server per request. The only state lives in `UserState`, and the same user finds the same draft from any chat.
- `create_order` and `submit_draft` share one function (`createOrder` in `order-tools.ts`), so there is one order-saving path.
- Server version 0.9.0.

## Decisions

- **Object name:** `org:<orgId>:user:<userId>` from the existing `tenantObjectName` helper, taken only from the verified token identity. It never comes from tool input, so a prompt-injected ID cannot reach another user's draft.
- **`add_to_draft` takes the new total, not an increase.** If the rep says "10 more chairs" and the draft has 30, the model reads the draft with `view_draft` and sends 40. Reason: if the same call arrives twice (retry or duplicate), a total gives the same draft, while an increase would double it. The tool description says "quantity is the total wanted, not an increase" and the reply returns the new total. `quantity: 0` removes a product.
- **A draft is for one customer.**
- **Submit order of work:** mark the draft "submitting" first, then write to Neon, then clear the draft. Two simultaneous submits saved one order. If the order is refused, the draft stays. If the result is unclear, the draft stays locked (check `list_orders`, then `clear_draft`); a stale lock can be cleared after 5 minutes.
- **Rate limit** is a sliding window (20 in any 60 seconds). The check and the counter update are one synchronous method (`takeWrite()`) with no `await` inside, so simultaneous calls cannot slip past. A refusal says how many seconds to wait and that nothing changed. Refused calls are not counted. If the count cannot be read, the write is refused. Reads are not limited. `submit_draft` counts once.
- **Nine write tools are limited**, including `add_policy_document`, `invite_member` and `remove_member`. A test reads the write tools from `tools/list`, so a new write tool added without the check fails the test.
- **The limit counts calls, not real changes.** A `clear_draft` on an empty draft changes nothing but still counts. Counting only real changes would let a client hammer the server with free no-op calls.
- **Alarm** is measured from the last change: every draft change sets the alarm 24 hours ahead. The handler checks the stored time before deleting, so an old alarm cannot delete a newer draft, and running it twice is harmless. A "submitting" draft is left alone until its 5-minute lock is stale.
- Draft and timer live in storage, not class fields, because the object leaves memory when idle.

## Evidence

- `claude.png`: Claude (Cedar Ridge) builds a draft over several messages (5, then "make it 12" gives 12), shows it, opens a new chat and finds the same draft, submits it (order #156, 12 x PKR 560 = PKR 6,720, draft empty afterwards), then 25 `clear_draft` calls: 20 succeed, 5 refused with the wait time.
- `chatgpt.png`: ChatGPT (Brightline) builds a draft for Karachi Foods (5, then 12 Black Tea 500g), finds it in a new chat, submits after confirming (order #155, 12 x PKR 980 = PKR 11,760), and shows no active draft after.
- `npx cf durable-objects namespaces list` shows `learn-mcp-step-11_UserState` with `use_sqlite: true`.
- Deploy output showed `Durable Object exports reconciliation: Created: UserState` and the `env.USER_STATE` binding.

## Tenancy

- A test writes a value in company A's object and shows that company B, with the same user ID, cannot see it (two different object names).
- The existing tenancy tests on both databases (shared and enterprise) still pass.

## Tests

- Full suite: 440 of 440 pass in 33 files (about 23 minutes), including the tenancy tests on both databases.
- Rate limit: 50 truly simultaneous calls let exactly 20 through; 30 simultaneous `clear_draft` calls over MCP let 20 through and refused 10.
- Alarm (controlled clock): a draft last touched 23 hours ago survives, 25 hours ago is deleted, a later change survives the old alarm, and running it repeatedly does nothing extra.
- Submit: two simultaneous `submit_draft` calls saved one order; a refused order keeps the draft.
- Existing `create_order` tests still pass after the shared-function refactor.

## Client support

- Claude and ChatGPT both build, view and submit drafts and see the same draft from a new chat.
- Claude ran the 25-call rate-limit test.
- ChatGPT cut two long runs of repeated `clear_draft` calls short with "the execution was interrupted" (25 calls, then 22 calls), so the rate limit was not shown in ChatGPT. It is proven by the Claude run and by the simultaneous-call unit tests.
- Sometimes a client opens the order form instead of using the draft tools; naming "the draft tools" in the message fixes it.

## Known limits

- A crash after Neon saves the order but before the draft clears could let the same draft be submitted again after it is cleared and rebuilt. An idempotency key per draft would close this; not built.
- The 24-hour alarm was tested with a controlled clock only, not waited out live.
- The error text says "20 changes a minute" while the limit counts write calls.
- Draft in a new chat shows the customer by email in Claude, not by name (display only).

## Project defence

Step 11 is not a milestone, so no defence video.

## Reflection

1.
2.
3.
