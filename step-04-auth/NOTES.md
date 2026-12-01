https://learn-mcp-step-04.zaeem-learn.workers.dev/mcp

# Step 04 notes

## What this step adds

- **Sign-in:** the server is an OAuth-protected resource. Better Auth runs in the same Worker, with its data in Cloudflare D1. Users sign in with Google only.
- **Pages:** sign-in, company picker (for users in more than one company) and consent.
- **Companies and roles:** Better Auth's organization plugin. A first sign-in creates a personal company with the user as `admin`.
- **Protected `/mcp`:** a request without a valid token gets 401, with a `WWW-Authenticate` header pointing to the discovery metadata.
- **Client registration:** Client ID Metadata Documents (CIMD), fetched only from `claude.ai` and `chatgpt.com`. Dynamic Client Registration (DCR) remains as a rate-limited fallback.
- **Private notes:** each user sees and changes only their own notes in the company they connected with.
- **Admin tool:** `list_company_members`. Members get a `403 Forbidden` tool error.
- **Build fix:** `wrangler.jsonc` has `"alias": { "zod/v4": "zod" }`. Without it, the Wrangler bundle never initialised zod for the MCP SDK and the Worker failed to start (`ZodLazy is not a constructor`).

Last recorded checks: typecheck clean and 28 of 28 tests passing. Deployed version: `c6e5c46e-e6eb-4671-95ca-7caed7fe79a9`.

## Tenant isolation design

| Value | Where it comes from |
| --- | --- |
| User ID | `sub` claim of the verified access token |
| Company (`orgId`) | `org_id` claim of the verified access token, chosen when the user connects |
| Role | The `member` table in D1, read on every `/mcp` request |

- **Token checks:** signature, issuer, audience (`<origin>/mcp`), expiry, token type `at+jwt`, and the presence of `org_id`.
- **No tool input:** no tool or resource takes a user ID or company ID, and there is no switch-company tool.
- **Key prefix:** `org:<orgId>:user:<userId>:note:<noteId>`. The four note tools and `note://{id}` (list and read) use only the caller's prefix.
- **Membership:** a removed member gets 403 on the next call, and a role change applies on the next call. A token refresh is refused for a non-member.
- **D1 queries:** one per `/mcp` request, for membership. A new isolate, an expired key cache (5 minutes) or an unknown key ID adds one for the public signing keys. Only public keys are cached.
- **Caching:** resource list and read results are marked `cacheScope: "private"`.
- **Admin tool:** lists only the connected company. The `admin` and `owner` roles are allowed.

### How it is tested

`list_notes`, `get_note`, `delete_note`, `resources/list` and `resources/read` each have their own test. Each checks a colleague in the same company, the same user in another company and someone in another company. A sixth test checks the key format.

I broke the shared key prefix twice, once removing the user ID and once the company ID. Both times all six tests failed, and all tests passed again after restoring the code.

These tests run locally. Isolation with a second Google account: **not tested live**, covered by the automated tests (the six above, in a suite of 28).

### Live check across clients

**Verified on 2026-12-01:** a note created in Claude appeared in ChatGPT's note list, so both clients saw the same user and company. (An earlier note was missing from the ChatGPT screenshot because I had deleted it before taking it.)

## Client registration

Both clients used **CIMD**.

| Client | `client_id` | Token endpoint authentication |
| --- | --- | --- |
| claude.ai | `https://claude.ai/oauth/mcp-oauth-client-metadata` | `none` |
| ChatGPT | `https://chatgpt.com/oauth/client.json` | `private_key_jwt` |

Evidence, from the first connections on 2026-12-01:

- D1 `oauthClient` rows for both have discovery type `cimd`. They were created at 14:19:04 UTC (Claude) and 14:25:05 UTC (ChatGPT).
- The live logs show authorize requests carrying those two client IDs, and no request to the registration endpoint.
- Apart from my own "CPU test" clients, these were the only two registered clients.
- Claude Desktop also worked and added no registration of its own.
- ChatGPT had one token request fail with 400 before one succeeded. The cause is not known.

## CPU time on the free plan

The Workers Free limit is 10 ms of CPU per request. All figures are milliseconds from `wrangler tail`. They are small samples, taken on different deployed versions.

### `/mcp` tool calls, with a real token

| Call | Samples | Min | Median | Max | Over 10 ms | 1102 |
| --- | --- | --- | --- | --- | --- | --- |
| First `/mcp` call after deploy (`list_notes`) | 1 | 62 | 62 | 62 | 1 | 0 |
| `create_note` | 5 | 6 | 9 | 24 | 2 (11, 24) | 0 |
| `list_notes` | 5 | 6 | 8 | 25 | 2 (25, 25) | 0 |
| Both tools combined | 10 | 6 | 8.5 | 25 | 4 | 0 |

In the same run, 5 `delete_note` calls took 6 to 9 ms, and 6 later verification calls took 7 to 27 ms (2 over 10).

### Sign-in with Google

| Request | First run: samples and CPU | Second run (after a fresh deploy), 1 sample each |
| --- | --- | --- |
| Sign-in start (`POST /sign-in`) | 1: 8 | 10 |
| Google callback | 1: 41 | 47 |
| Authorize | 4: min 7, median 9, max 13 | 80 |
| Consent page | 1: 5 | 6 |
| Consent submit | 1: 20 | 64 |
| Token exchange | 1: 31 | 98 |
| Client registration (DCR) | 4: 8, 13, 17, 44 | 120 |

The first run also recorded a first page load after deploy at 28 ms (1 sample), and four later sign-in page loads at 0 ms. No recorded request in either run hit error 1102.

### While the real clients connected

| Path | Samples | Min | Median | Max |
| --- | --- | --- | --- | --- |
| `/mcp` (includes 401 replies) | 37 | 1 | 16 | 68 |
| Token endpoint (includes one 400) | 3 | 32 | 111 | 144 |
| Google callback | 2 | 33 | not calculated | 38 |

CPU time after the security-review deploy: **not measured**.

### Accepted risk

I am staying on the free plan. [Costs and cleanup](../docs/costs-and-cleanup.md) says: "Stay on free plans unless a step says otherwise."

Many requests above go over 10 ms. They mostly succeeded, but Cloudflare can stop an over-limit request with error 1102, as happened once in the password test. Sign-in is the heaviest part. No 1102 in a small sample does not show it will not happen.

## Why Google sign-in instead of passwords

I first built email and password sign-in with Better Auth's default hashing (scrypt) and measured it on Cloudflare, with 8 sign-ups and 8 sign-ins.

| Request | Captured | CPU min / median / max (ms) | 1102 |
| --- | --- | --- | --- |
| Sign-up | 7 of 8 | 124 / 131 / 191 | 0 |
| Sign-in | 8 of 8 | 40 / 122 / 185 | 1 (the 8th) |
| Authorize (no hashing) | 13 | 14 / 19 / 24 | 0 |

The 40 ms sign-in is the one Cloudflare stopped (`Worker exceeded CPU time limit`, HTTP 503). The median was about 12 times the limit.

I switched to Google sign-in only and disabled email and password. This removes password hashing from the Worker, but does not bring every request under 10 ms. PBKDF2 on Cloudflare: **not measured**.

## Security review

| Finding | Severity | Fix | Check |
| --- | --- | --- | --- |
| Preview URLs served old versions, using the same D1 and KV. One old version answered `tools/list` with no token, and earlier ones had password sign-up. | High | `preview_urls: false` | Live: the preview URLs of all 8 versions returned 404 |
| An admin could invite someone as `owner`, change the company slug to another user's pattern, and create OAuth clients without the registration limit. An admin could not add themselves to another company. | High | Only the auth endpoints OAuth needs are public | Reproduced locally before the fix. Live after it: 33 blocked paths, GET and POST, all 404 |
| Google access and ID tokens were stored in D1, though never used. | Low | New sign-ins store none; SQL cleared the two older accounts | Local test passes. Remote D1 **verified**: `access_token`, `id_token` and `refresh_token` all 0 on both accounts, before and after the re-test |
| An app could use a very long name, or hidden text-reordering characters, on the consent page. | Low | Name cleaned and cut to 80 characters | Local test |

What held:

- Bad signature, issuer, audience, expiry, token type or missing company are refused.
- Redirect URIs must match exactly (any port on localhost), unsafe ones are refused, and PKCE S256 is required.
- Of 20 simultaneous registrations from one address, 5 were accepted (local test).
- Consent page values are HTML-escaped, and the forms have CSRF protection.
- The three secret values in `.dev.vars` appeared in no committable file or Git history, and `.dev.vars` is ignored.

After the security deploy: re-test of claude.ai and ChatGPT marked done. Detailed results and logs were **not recorded**.

Not checked: Google Cloud console settings and the strength of the remote secret.

## Accepted limits

- **Access tokens:** valid until they expire (1 hour, the library default), even after consent is revoked or the user signs out. Removal from the company applies at once.
- **Registration limit:** 5 per 60 seconds per address (an IPv6 /64 counts as one). Many addresses can still register many clients, and unused clients are not cleaned up. The limit was tested locally, not on the live Worker.
- **`cross-spawn` advisory:** `npm audit` reports one critical issue in `cross-spawn` 7.0.6, [command injection on Windows when spawning batch files](https://github.com/advisories/GHSA-ghv9-86vm-4v8m). It arrives through `agents` and `@modelcontextprotocol/client`. A search of the bundled Worker code found no `cross-spawn`. npm reports a fix is available; I have left it unfixed.
- **Isolation tests:** the broken versions changed only the shared key prefix. A bug that skips the prefix in a single tool and reaches another user's key was not separately tested.
- **DPoP:** sender-bound tokens are refused, because replay protection would need a database write per request.

## What I removed

**Resource "list changed" notifications.** The broadcast reached every connected user, so one user's activity was announced to others. The server now declares `listChanged: false`, and a client that subscribes anyway gets an empty subscription that closes.

## Project defence

Project defence video: <link>

## My understanding

TODO
