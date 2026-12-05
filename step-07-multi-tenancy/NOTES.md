https://learn-mcp-step-07.zaeem-learn.workers.dev/mcp

# Step 7: Multi-Tenant MCP Server and Databases

Design and reasoning: see `TENANCY.md`.

## What was built
- 12 tools. No tool takes an org, user or tier input. Every input is a strict schema, so a stray `org_id` or `user_id` gets an "Unrecognized keys" error.
- Most companies share one Neon schema, protected by forced RLS (`org_id = current_setting('app.tenant_id', true)`).
- The enterprise tier gets its own Neon project and its own Hyperdrive config.
- A `tenants` table in D1 (org_id, tier, hyperdrive_binding) tells the router which database to open. It has to be in D1 because the router needs the tier before it can open any database. This is a deliberate exception to "D1 for auth only".
- The router has no fallback to the shared database. An unknown tier or binding throws.
- Company tools: list_my_companies, get_company_settings, update_company_settings (admin), invite_member (admin), remove_member (admin).

## Evidence
- `claude.png`, `claude-refusal.png`: shared company, user 1.
- `chatgpt.png`, `chatgpt-refusal.png`: enterprise company, user 2, different data.

## Which check catches which bug
- RLS-based tenancy suite and matrix: catch a router fallback to the shared DB and cross-company leaks.
- A query that forgets its tenant filter is NOT caught by RLS-based tests, because RLS still blocks the rows. Only a check run as the owner role (which bypasses RLS) would catch it. I did not re-demonstrate this for step 7.

## Known limits
- Free plan only. The Worker CPU limit is 10 ms on free; measured requests are higher, but I never saw error 1102.
- Settings cache in KV has a 60 s TTL, so a change can be stale for up to 60 s on another request.
- The server sends no email. invite_member returns an accept link.
- The server has no resources, prompts or notes, only tools.
- The two refusal screenshots are model-level (the model saw no org_id field and did not call the tool). The server-level refusal is covered by tests only.
- The Claude screenshot shows no new order being created; the ChatGPT one does (order #155).
- Intermittent, unexplained: the test matrix sometimes stalled for 180 s or hit a DNS failure. Lock contention was ruled out (pg_stat_activity and pg_locks were empty). A rerun passed.
- Step-6 leftovers (company f1af667d and `demo` rows) are visible only to the owner role.
- Not finished: the full `npm test` run in groups, and the member-refusal screenshot.

## Reflection
1. 
2. 
3. 
