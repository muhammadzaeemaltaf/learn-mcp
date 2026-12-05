# TENANCY.md: how Stockroom keeps companies apart

Status: plan only. Nothing here is built yet. This file records the decision and the plan for step 7, and the code follows it.

Sources: Neon's [multitenancy guide](https://neon.com/docs/guides/multitenancy) and [plans page](https://neon.com/docs/introduction/plans), and book lessons 18.9, 18.10, 18.12, 18.13, 18.14, 19.7, 19.9, 19.10, 19.11 and 19.12. The two field-guide checklists (F7, F9) were read only partly word for word, so check them against the book before you rely on their exact wording.

## 1. The decision

- **Most companies (the shared tier):** shared tables with row-level security (RLS), as built in step 6. One migration, the lowest cost, and a query that forgets its filter still sees only its own company's rows.
- **An enterprise company (the dedicated tier):** its own Neon **project**, with its own Hyperdrive config. Used only when a company has a reason we can write down: a contract, a data-in-one-country clause, its own backup schedule, or traffic that would slow the others.
- **Rejected: a schema per company.** Neon does not recommend it for SaaS. It costs a set of tables per company and still needs one migration per company, and it protects only as well as the connection points at the right schema every time. It is the worst of both options.
- **Rule from the book (19.7):** start with shared tables and RLS, and move a company out only for a reason you can write down.

## 2. The comparison

| | Shared schema + RLS | Schema per company | Database per company | Neon project per company |
|---|---|---|---|---|
| Isolation | Enforced by policy. Forced RLS covers a forgotten filter. Depends on the company being set correctly, once per transaction. | Depends on the connection being pointed at the right schema every time. | Strong. Depends on opening the right database. | Strongest (instance-level). |
| Cost | Lowest: a few rows per company. | A set of tables per company. Neon says it does not reduce cost or complexity. | A database, often with its own compute. | Close to zero when idle (scale to zero). |
| Migrations | One run. | One run per company. | One run per company. | One run per company, automated. |
| Noisy neighbours | A heavy company slows the others. Per-company limits and the dedicated tier are the answer. | Thousands of schemas strain the catalog. | Own connection limits and bill. | Own compute, so no spillover. |
| Backups | One restore point for everyone. | Limits instant restore. | Per-company schedule. | Per-company point-in-time restore. |
| Compliance | Gets harder as you grow. | Extra risk. | Fits a data-in-one-country clause. | Can sit in its own region. |
| Export and delete a company | Through the same rules, by `org_id`. | Copy or drop one schema. | Copy or drop one database. | Copy or drop one project. |

Neon prefers a project per tenant over a branch per customer, and says a database per user is easy to design and highly secure.

## 3. The enterprise tier: a Neon project, on the free plan

- **Why a project, not a branch.** The free plan allows 10 branches per project and extra branches are not available. A branch also lives in the same project as the shared data, so it is not the separation an enterprise pays for. A new project is free: Free allows 100 projects per account.
- **Cost to us: $0.** Nothing is billed on Free. At a limit, compute suspends or writes fail, and nothing is deleted. Limits to live with (Neon plans page, updated 2026-12-01): 1 GB storage per project and 20 GB for the account, 100 CU-hours per project, scale to zero after 5 minutes (so the first request is slow), a 6-hour restore window. Upgrading is a manual change, and we do not make it.
- **Three branches in the enterprise project: `main`, `dev` and `test`.** `main` is what the deployed Worker uses. `dev` is for local work. `test` is the only branch tests may point at, because tests wipe their database. Tests must never point at `main` or `dev`, here or in the shared project. The guard in `test/db/guard.ts` blocks by host, so the `BLOCKED_DB_HOSTS` list must include the enterprise project's `main` and `dev` hosts as well as the shared project's. This is 3 of 10 branches in that project.
- **Hyperdrive.** One config per database, caching off. The shared tier has its config (`step-07`) and the enterprise `main` branch has its own. `dev` and `test` are reached by the migration script, the local dev setup and the tests, never through the deployed Worker's binding.
- **Not yet checked:** the free limit on Hyperdrive configs per account. Check it in the Cloudflare dashboard before creating the enterprise config.

## 4. Where the tenants table lives: D1

The `tenants` table (`org_id`, `tier`, `database binding name`, plus the Hyperdrive binding to use) lives in **D1**, beside Better Auth's membership tables.

**Why D1:**
- The router has to know the tier before it can pick a database, and D1 already answers the membership and role check on every request (`mcp-auth.ts`). One lookup can return membership, role and tier together.
- It is control-plane data about companies, like the organization table, not business data.

**Why it cannot live in the dedicated database:**
- That is circular. To read the tier you must already have opened the right database, and the tier is what tells you which one.
- A company's own database holds that company's data. If the routing row lived there, anything with write access to that database, including a bug in a tool, could change its own tier or the binding it points at.
- A dedicated database cannot hold the list of all companies, because it holds one.

**Why not the shared Neon database either:** it would work, but the shared tables are protected by RLS keyed on a company that is not yet known, so the router would need a special unprotected table or role on the one database that is meant to have none. D1 avoids that, and the lookup is one query beside one we already make.

**Cost of this choice, recorded honestly:** `AGENTS.md` says D1 is "used only for auth data". The tenants table is routing data for the company, held beside auth data. This is a deliberate exception chosen for this step. Keep it to routing fields only: no business data, no settings, no secrets. Hyperdrive binding names are names, not connection strings. It is a new D1 migration, applied locally and remotely like `0001_better_auth.sql`.

**Who writes it:** only a script or screen that checks who is asking (18.14: nobody changes the sign-in tables by typing queries by hand). No MCP tool changes a tier.

## 5. Where the tenant comes from

Resolved once per request, in one tenant module, and passed to everything:

`{ orgId, userId, role, tier }`

- `orgId` and `userId` come from the verified token (`org_id` claim), chosen by the person when they connect. A token speaks for one company for its whole life. There is no switch-company tool: a person in two companies reconnects.
- `role` and membership are read from D1 on every request, so a removed member or a demoted admin loses access on their next call. (The book's looser rule is that removal takes effect when the token runs out, at most 10 minutes. This step is stricter.)
- `tier` is read from the tenants table in D1 in the same request.
- The company is never read from a header, a tool input, the address or anything the model writes. No tool, resource or prompt takes a company or user ID as input.
- A token with no company claim is refused. A company with no data connected gets a clear message, never an empty list and never another company's rows.
- Membership decides which company's data a call may touch, and the role decides what the call may do there.

## 6. Every place the server touches company data

| Place | Today | Plan |
|---|---|---|
| Token check (`mcp-auth.ts`) | `org_id` claim, membership and role read from D1 each request. | Becomes the tenant module: returns `{ orgId, userId, role, tier }`. Searchable in one place. |
| Business tools: `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order` | `forTenant({ orgId })` sets `app.tenant_id` for one transaction, and every query also filters by `org_id`. | `forTenant` asks the tenant router for the right database (shared Hyperdrive or the company's own) and still sets the company per transaction. Tools never know the tier. |
| `list_company_members` | Reads D1 with `orgId` from the token, admin only. | Same, through the tenant context. |
| Company tools to add: `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` | Not built. | See sections 7 and 8. |
| Resources and prompts | None in this server. | If added later, they take the tenant context like tools, and any result that depends on the caller is returned with `cacheScope: "private"`. |
| Workers KV | None in this step. | Company settings cache only, under `tenantKey(ctx, "settings")` (section 7). |
| Logs | `console.error` with error codes only. | One structured line per tool call: company, user, tool, outcome, duration. Never the token, inputs or results. |
| Durable Objects, queues, Workflows, tasks | None yet. | Not built. The key helpers exist so steps 11 to 16 start correct: names start `org:<orgId>:...`, and every message carries `orgId`, `userId` and `requestId`. |

## 7. Settings and KV

- Per-company settings (currency, fiscal year start, sales threshold) are stored in **Neon**, in a settings table with the same RLS as every business table, one row per company.
- **KV caches the company's settings, not the tenants table.** The key is `tenantKey(ctx, "settings")`, which produces `org:<orgId>:settings`. The tenants table is never cached in KV: it is read from D1 each request so that a tier change or a removal takes effect at once.
- A cached value may be up to a minute stale, which is fine for settings. The cache is cleared when settings are updated, after the database commit.
- Two limits to know. KV is global and eventually consistent, so a delete reaches every location within about a minute, not instantly. And a read that began before an update can fill the cache with the old row just after the delete, which stays for at most the 60-second expiry.
- The table is `public.company_settings`, in the same forced row-level security as every business table. The connector role may read, insert and update, never delete or truncate.
- A company with no settings row is a loading error, caught before its first tool call. There is no shared default.
- Code compares amounts with the threshold. The model never does the arithmetic.

## 8. A company's life

- **Creating a company:** done by the operator (us), not by a company's admin. It writes the tenants row, runs the sign-in matrix against the new company, and gives the dedicated tier its project, migrations and Hyperdrive config. Test it before the first real sign-in.
- **Inviting:** admin-only `invite_member` and `remove_member`, writing through Better Auth's database adapter inside the tenant context, with the tool checking the caller's admin role itself. The organization plugin's endpoints expect a browser session, not the connector's OAuth token. The invitee accepts on a signed-in page of the server.
- **Limit, recorded as the README requires: the server sends no email, so an invitation is accepted only for a signed-in user whose verified email matches the invitation.** An unverified or different email is refused, and the page never trusts an email domain to choose a company.
- **How the accept page checks the person (`/accept-invitation`).** The link carries only the invitation's ID. A visitor who is not signed in sees a Google button and nothing about the invitation, not even that it exists. After signing in, the page accepts only if the invitation is `pending` and not expired, the signed-in user's `emailVerified` is true, and the user's email equals the invited address apart from capital letters. Every refusal uses one plain text that never shows the invited address. The accept itself is one D1 batch that claims the invitation and adds the member once, so a second click or tab changes nothing. The form needs the same CSRF cookie and origin check as the other pages.
- **What the accept page cannot do.** Aliases are different addresses: `ana+x@gmail.com` and `a.na@gmail.com` do not match `ana@gmail.com`. Whoever holds the link and also controls a verified Google account with the invited address can join, so the admin should send the link only to that person. `invite_member` shows the link to the admin because the server sends no email.
- **Which parts use Better Auth's adapter.** Inviting and removing use the organization plugin's adapter (`getOrgAdapter`), inside the tenant context, with the tool checking the caller's admin role itself. Accepting uses one D1 batch instead, because D1 has no interactive transactions and the batch is atomic.
- **Removing a member:** their membership is deleted, their saved sign-ins (refresh and access tokens and consent) for that company are deleted, and the next call fails with a 403. The tool refuses to remove the caller or the company's only admin. Their other companies are untouched. A role change does the same.
- **Closing a company:** mark it to take no new tokens, delete its consent records and refresh tokens, wait out the last token's lifetime, then export and delete its data. Deletion is proven by counting zero rows in every table as the owner.

## 9. Migrations across tenants

- Every migration is a numbered file in `db/migrations/`. A migration that has run is never edited.
- Add a script, `migrate-all-tenants`, that reads the tenants table and applies the same migrations to the shared database and each dedicated database.
- **It takes `EXPECTED_DB_HOST` per target.** For each target it prints the host first and stops before connecting if the host is not the one expected for that target. It never guesses a host and never reads a connection string from the Worker. Only the migration scripts use the owner's connection string, from a git-ignored file.
- It runs for `dev` before `main`, never against `test` unless it is migrating the test branch on purpose, and it stops on the first target that fails.
- The tenants table itself is in D1, so it is migrated with `wrangler d1 migrations apply`, not with this script.

## 10. Rules every later step keeps

- **Names.** KV keys, Durable Object names, cache entries and log fields start with the company, built with the tenant helpers.
- **Background work.** Every queue message, Workflow run, task and event carries `orgId`, `userId` and `requestId`, and the handler re-checks membership and role right before each consequential action.
- **Data.** Every business table has `org_id` in its primary key and in every foreign key, with RLS enabled and forced. The connector role has no `BYPASSRLS`, no `TRUNCATE`, and no way to reach a `SECURITY DEFINER` function. Hyperdrive query caching stays off, because a cached result does not know which company the transaction was set for.
- **One company per transaction.** `set_config('app.tenant_id', $1, true)`, with the value as a parameter, never `false` and never pasted into the SQL. A path that forgets the company then sees no rows.
- **Same "not found".** A missing row and another company's row give identical replies, apart from the id typed.
- **No SQL written by the model.** Every value is a parameter.
- **Errors, counts and logs** never reveal another company's data.

## 11. What RLS does not protect (19.10)

The setting `app.tenant_id` is not a proof of identity. RLS trusts it fully, so the real boundary is: the token check, the one place that sets the company (`forTenant`), and who holds the connector role's password. The gaps outside RLS, each with where we cover it:

1. Unique and foreign-key checks ignore policies: every key includes `org_id`.
2. Error text and row counts: identical "not found" replies.
3. Roles that skip policies: the connector role is checked (no `BYPASSRLS`, not a superuser, no `SECURITY DEFINER` access).
4. Exports and backups: a company's export holds only its own rows.
5. SQL written by code: parameters only.
6. Logs and traces: no rows, SQL or connection strings.
7. Timing: accepted, untested.

A "helpful" change that takes the company from a tool input for admins would pass every policy and leak. Review must check any new place that reads a company, any new shared value, and any tool that skips the tenant context.

## 12. How we prove it

- Keep the existing `worker`, `db`, `matrix` and `query-check` test groups passing.
- Add a cross-tenant suite that runs for **a shared-tier company and a dedicated-tier company**: company B cannot read, count or detect company A's rows through any tool, a dedicated-tier company cannot reach the shared database, and no tool accepts a company or user ID as input.
- Race tests: many pairs of calls from two companies at once, and one pooled connection reused with alternating companies.
- Sign-in matrix routes: another company's token, a planted `X-Tenant` header, a tool input naming a company, a removed member asking for a fresh token, a demoted admin.
- Planted-bug drills on a throwaway branch (not in this step's code): company set per connection, a query missing its company parameter, the owner role as the connection, a table without forced RLS.
- Tests wipe their database, so they run only against a `test` branch: the shared project's `test-step-07` and the enterprise project's `test`. The guard refuses any host on the blocked list.

## 13. Open items

- Create the enterprise Neon project with branches `main`, `dev` and `test`, and confirm each host before any script touches it.
- Check the Cloudflare free limit on Hyperdrive configs before creating the enterprise config.
- Hyperdrive with `set_config(..., true)` is marked "not yet run online" in the book's field guide. Step 6 ran it, and step 7 reruns it for both tiers.
- Re-read the field-guide checklists F7 and F9 against the book.

## The cross-tenant test suite (`test/tenancy/`)

Company A is on the shared test branch and company B on the dedicated one. Each acts as itself and tries to reach the other, through the real tools, the real routing (`routeTenant`) and the real row-level security, as the connector role. Both branches are wiped by every run, so the suite refuses unless `EXPECTED_DB_HOST` and `EXPECTED_DB_HOST_ENTERPRISE` name exactly the two test branches (it prints both hosts first). Each database also holds a decoy row of the *other* company, so on that database only row-level security stands between them.

Run it with `npm test` (the `tenancy` project), or on its own: `EXPECTED_DB_HOST=<shared test host> EXPECTED_DB_HOST_ENTERPRISE=<enterprise test host> npx vitest run --project tenancy`.

### What it attempts (each way, A to B and B to A)

- Every data tool, as one company, shows no name, setting or number of the other, and does show its own (so the test is not empty).
- Guessed order IDs: cursors built from the other company's real IDs, and `create_order` with the other's customer and products, which writes nothing on either database.
- Settings across the line: a write changes only the caller's row; reading, updating and inserting for the other company through `forTenant` fail.
- KV keys: all keys stay under `org:<orgId>:`, a key cannot be built for another company, and clearing one cache leaves the other.
- A query with its WHERE clause removed, run through `forTenant` as the connector: `select`, `update` and `delete` see or touch only the caller's rows, or are refused.
- Every tool in `tools/list` refuses a stray `org_id`, `user_id` or `tier`, and no switch-company tool exists.
- A token naming a company the user is not in, or one that does not exist: 403 on every call.
- Access after `remove_member`: the same token works before and gets a 403 after.
- A demoted admin keeps member tools and is refused by all three admin tools, in the reply.
- An enterprise company with a missing, shared-named or non-database binding: an error, never the shared database. D1 itself refuses an enterprise row with no binding.

### Results (2026-12-05, both test branches)

A clean run of the whole project, in three groups, one at a time: **111 of 111 passed** (62 in 168 s, 34 in 148 s, 15 in about a minute).

The first run found 14 failures, all wrong assumptions in my tests and none a leak. I fixed the tests, not the server: a Hyperdrive binding's connection string in tests is a local proxy name, not the Neon host (so routing is proven by which database holds which data); the connector has no right at all on some staging tables and no update or delete on `customers` (a refusal counts as blocked); both sides wrote the same threshold; and `tenantKey` accepts `".."`, which is harmless in KV.

### Does the suite catch a bug? (planted on purpose, then reverted completely)

1. **The router falls back to the shared database when an enterprise binding is missing.** Caught: 4 tests failed (the three bad-binding companies and the null-name check). `list_orders` succeeded where it must refuse.
2. **`list_orders` without its tenant filter (`where org_id = $1` removed).** **Not caught: 70 of 70 passed.** Row-level security still returned only the caller's rows, so nothing leaked and nothing failed. This is defence in depth working, and also a limit of this suite: it proves no data crosses, not that every query carries its own filter. A missing filter shows up only if row-level security is also wrong, which the matrix and the no-WHERE tests check separately.

Both changes were reverted and `src/` was compared with a copy taken before (`diff -r` identical). Git cannot show this, because `src/` is not yet committed.

### What could not be tested, because this server has no resources, prompts or notes

- `resources/list` and `prompts/list` answer 404 (method not found) and no tool reads or writes notes. The suite only proves that guessed `notes://`, `ui://`, `stockroom://` and `file://` URIs and a guessed prompt name return an error and none of the other company's data. It cannot prove that a per-company resource or prompt list is scoped, or that `cacheScope: "private"` is set, because nothing exists to scope. Step 10 (skills) must add those tests when per-company skills exist.
- "Guessed KV keys" cannot be tried through any tool, because no tool takes a key. The suite proves the keys the server builds are per company and that a key for another company cannot be built with `tenantKey`.
- Not covered: Durable Objects, Queues, Workflows and background work (later steps), the real Google sign-in, and a real Hyperdrive in front of Neon (tests connect through a local binding).
