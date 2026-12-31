import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vitest";
import { createAuth } from "../src/auth";
import { fetchClientMetadataResource, isAllowedMetadataUrl } from "../src/cimd-fetch";

const ORIGIN = "http://localhost:8787";
const REDIRECT = "http://localhost:3000/callback";

beforeAll(() => applyD1Migrations(env.AUTH_DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS));

// A browser with a cookie jar, which does not follow redirects.
function browser(ip: string) {
  const jar = new Map<string, string>();
  const visit = async (url: string, form?: Record<string, string>, origin = ORIGIN) => {
    const headers = new Headers({ "cf-connecting-ip": ip, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") });
    if (form) headers.set("Origin", origin);
    const response = await exports.default!.fetch(new URL(url, ORIGIN).href, {
      headers,
      redirect: "manual",
      ...(form ? { method: "POST", body: new URLSearchParams(form) } : { headers: (headers.set("Accept", "text/html"), headers) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      jar.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
    }
    return response;
  };
  return Object.assign(visit, { cookies: () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ") });
}
type Browser = ReturnType<typeof browser>;

const unescape = (value: string) => value.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
async function open(visit: Browser, url: string) {
  const response = await visit(url);
  const html = await response.text();
  const field = (name: string) => unescape(html.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1] ?? "");
  return { response, html, fields: { csrf: field("csrf"), oauth_query: field("oauth_query") } };
}
const location = (response: Response) => {
  expect(response.status).toBe(303);
  return response.headers.get("location")!;
};

async function register(name: string, ip = "198.51.100.1") {
  return exports.default!.fetch(`${ORIGIN}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
  });
}

// Stands in for Google's token endpoint. The real one is only reached by the
// Worker, which reads the profile from the ID token it returns.
async function signInWithGoogle(visit: Browser, signInUrl: string, fields: Record<string, string>, person: { sub: string; email: string; name: string }) {
  const google = new URL(location(await visit(signInUrl, fields)));
  expect(google.origin).toBe("https://accounts.google.com");
  expect(google.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/google`);
  expect(google.searchParams.get("client_id")).toBe("test-google-id");
  const part = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const idToken = `${part({ alg: "RS256", kid: "test" })}.${part({ ...person, email_verified: true, aud: "test-google-id", iss: "https://accounts.google.com" })}.c2ln`;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    expect(new Request(input).url).toBe("https://oauth2.googleapis.com/token");
    return Response.json({ access_token: "google-access", id_token: idToken, token_type: "Bearer", expires_in: 3600 });
  });
  const response = await visit(`/api/auth/callback/google?code=google-code&state=${encodeURIComponent(google.searchParams.get("state")!)}`);
  spy.mockRestore();
  expect(response.status, response.headers.get("location") ?? "").toBe(302);
  return response.headers.get("location")!;
}

async function startAuthorization(visit: Browser, clientId: string) {
  const verifier = "v".repeat(64);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const query = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: REDIRECT,
    scope: "openid offline_access",
    state: "s1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  const response = await visit(`/api/auth/oauth2/authorize?${query}`);
  expect(response.status).toBe(302);
  return { verifier, next: response.headers.get("location")! };
}

async function token(body: Record<string, string>) {
  const response = await exports.default!.fetch(`${ORIGIN}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.9" },
    body: new URLSearchParams({ ...body, resource: `${ORIGIN}/mcp` }),
  });
  return { status: response.status, body: await response.json<{ access_token: string; refresh_token: string; error?: string }>() };
}
const claims = (jwt: string) => JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));

it("publishes the discovery metadata clients need", async () => {
  const get = async (path: string) => (await exports.default!.fetch(ORIGIN + path)).json<Record<string, unknown>>();
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    expect(await get(path)).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [`${ORIGIN}/api/auth`] });
  }
  const server = await get("/.well-known/oauth-authorization-server/api/auth");
  expect(server).toMatchObject({
    issuer: `${ORIGIN}/api/auth`,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    code_challenge_methods_supported: ["S256"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    registration_endpoint: `${ORIGIN}/api/auth/oauth2/register`,
  });
  expect(server.token_endpoint_auth_methods_supported).toContain("none");
});

it("signs a new user up, creates their company and puts it in the token", async () => {
  const evil = `<script>alert("x")</script>`;
  const clientId = (await (await register(evil)).json<{ client_id: string }>()).client_id;
  const visit = browser("198.51.100.2");
  const { verifier, next } = await startAuthorization(visit, clientId);
  expect(next).toContain("/sign-in?");

  const signIn = await open(visit, next);
  expect(signIn.html).toContain("Continue with Google");
  expect(signIn.html).not.toContain('type="password"');
  // CSRF: a wrong origin or token is refused before Google is involved.
  expect((await visit(next, signIn.fields, "https://evil.example")).status).toBe(403);
  expect((await visit(next, { ...signIn.fields, csrf: "wrong" })).status).toBe(403);

  const ayesha = { sub: "google-1", email: "ayesha@example.com", name: "Ayesha" };
  const consentUrl = await signInWithGoogle(visit, next, signIn.fields, ayesha);
  expect(consentUrl).toContain("/consent?");
  const consent = await open(visit, consentUrl);
  expect(consent.html).not.toContain("<script>");
  expect(consent.html).toContain("&#60;script&#62;");
  expect(consent.html).toContain("Ayesha&#39;s company");
  // A tampered query is not rendered at all.
  expect((await visit(consentUrl.replace("offline_access", "email"))).status).toBe(400);

  const back = new URL(location(await visit(consentUrl, { ...consent.fields, decision: "allow" })));
  expect(back.origin + back.pathname).toBe(REDIRECT);
  expect(back.searchParams.get("iss")).toBe(`${ORIGIN}/api/auth`);
  const issued = await token({ grant_type: "authorization_code", client_id: clientId, code: back.searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: verifier });
  expect(issued.status).toBe(200);

  const company = await env.AUTH_DB.prepare(
    "select o.id, m.role, m.userId from member m join organization o on o.id = m.organizationId",
  ).all<{ id: string; role: string; userId: string }>();
  expect(company.results).toHaveLength(1);
  expect(company.results[0].role).toBe("admin");
  expect(claims(issued.body.access_token)).toMatchObject({
    org_id: company.results[0].id,
    sub: company.results[0].userId,
    aud: expect.anything(),
    iss: `${ORIGIN}/api/auth`,
  });
  expect([claims(issued.body.access_token).aud].flat()).toContain(`${ORIGIN}/mcp`);

  // The real token opens /mcp.
  const mcp = await exports.default!.fetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: { Host: "localhost:8787", Authorization: `Bearer ${issued.body.access_token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } }),
  });
  expect(mcp.status).toBe(200);
  expect(await mcp.text()).toContain("list_company_members");

  // Signing in again is the same user and creates no second company.
  const later = browser("198.51.100.3");
  const repeat = await startAuthorization(later, clientId);
  const repeatPage = await open(later, repeat.next);
  // Consent was already given, so this goes straight back to the app.
  expect(await signInWithGoogle(later, repeat.next, repeatPage.fields, ayesha)).toContain(`${REDIRECT}?code=`);
  const counts = await env.AUTH_DB.prepare("select (select count(*) from user) as users, (select count(*) from organization) as companies").first();
  expect(counts).toEqual({ users: 1, companies: 1 });

  // Add a second company: the next connection must ask which one.
  const { userId } = company.results[0];
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare("insert into organization (id, name, slug, createdAt) values ('org-b', 'Beta Traders', 'beta', ?)").bind(new Date().toISOString()),
    env.AUTH_DB.prepare("insert into organization (id, name, slug, createdAt) values ('org-c', 'Not Mine', 'other', ?)").bind(new Date().toISOString()),
    env.AUTH_DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values ('m-b', 'org-b', ?, 'member', ?)").bind(userId, new Date().toISOString()),
  ]);
  const again = await startAuthorization(visit, clientId);
  expect(again.next).toContain("/select-company?");
  const picker = await open(visit, again.next);
  expect(picker.html).toContain("Beta Traders");
  expect(picker.html).not.toContain("Not Mine");
  expect((await visit(again.next, { ...picker.fields, organizationId: "org-c" })).status).toBe(403);
  expect((await visit(again.next, { ...picker.fields, organizationId: "org-b", csrf: "wrong" })).status).toBe(403);

  const consentB = location(await visit(again.next, { ...picker.fields, organizationId: "org-b" }));
  expect(consentB).toContain("/consent?");
  const shown = await open(visit, consentB);
  expect(shown.html).toContain("Beta Traders");
  const backB = new URL(location(await visit(consentB, { ...shown.fields, decision: "allow" })));
  const second = await token({ grant_type: "authorization_code", client_id: clientId, code: backB.searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: again.verifier });
  expect(claims(second.body.access_token).org_id).toBe("org-b");

  const refreshed = await token({ grant_type: "refresh_token", client_id: clientId, refresh_token: second.body.refresh_token });
  expect(claims(refreshed.body.access_token).org_id).toBe("org-b");
  // Once removed from the company, the refresh token stops working.
  await env.AUTH_DB.prepare("delete from member where id = 'm-b'").run();
  const refused = await token({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshed.body.refresh_token });
  expect(refused.status).toBe(400);

  // A fresh Google sign-in by someone with two companies goes to the picker.
  await env.AUTH_DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values ('m-b2', 'org-b', ?, 'member', ?)").bind(userId, new Date().toISOString()).run();
  const fresh = browser("198.51.100.4");
  const start = await startAuthorization(fresh, clientId);
  const startPage = await open(fresh, start.next);
  expect(await signInWithGoogle(fresh, start.next, startPage.fields, ayesha)).toContain("/select-company?");
});

it("accepts no passwords", async () => {
  for (const path of ["sign-up/email", "sign-in/email"]) {
    // Asked of Better Auth itself, so this checks the setting and not only the closed route.
    const auth = await createAuth();
    const response = await auth.handler(new Request(`${ORIGIN}/api/auth/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN, "cf-connecting-ip": "198.51.100.50" },
      body: JSON.stringify({ email: "a@example.com", password: "password123", name: "A" }),
    }));
    expect(response.ok).toBe(false);
  }
});

it("reuses one auth instance in an isolate", async () => {
  expect(await createAuth()).toBe(await createAuth());
});

it("limits dynamic client registration per address", async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) { statuses.push((await register(`c${i}`, "198.51.100.77")).status); }
  expect(statuses.slice(0, 5).every((s) => s < 300)).toBe(true);
  expect(statuses[5]).toBe(429);
});

it("fetches client metadata only from allowed hosts, without following redirects", async () => {
  for (const url of ["https://claude.ai/oauth/x", "https://chatgpt.com/oauth/client.json"]) expect(isAllowedMetadataUrl(url)).toBe(true);
  const bad = ["http://claude.ai/x", "https://claude.ai.evil.example/x", "https://evil.example/x", "https://claude.ai:8443/x", "https://a@claude.ai/x", "https://127.0.0.1/x", "nonsense"];
  for (const url of bad) expect(isAllowedMetadataUrl(url)).toBe(false);

  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 302, headers: { Location: "https://evil.example" } }));
  await expect(fetchClientMetadataResource("https://evil.example/jwks")).rejects.toThrow("not allowed");
  expect(spy).not.toHaveBeenCalled();
  expect((await fetchClientMetadataResource("https://claude.ai/x")).status).toBe(302);
  expect(spy.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  spy.mockRestore();
});

it("gives a signed-in admin no way to manage companies, roles, clients or accounts", async () => {
  const name = `Claude\u202E\n${"x".repeat(200)}`;
  const clientId = (await (await register(name, "198.51.100.60")).json<{ client_id: string }>()).client_id;
  const visit = browser("198.51.100.61");
  const { next } = await startAuthorization(visit, clientId);
  const first = await open(visit, next);
  const consent = await open(visit, await signInWithGoogle(visit, next, first.fields, { sub: "google-9", email: "admin@example.com", name: "Admin" }));
  // The app's name is cleaned and cut before it is shown.
  expect(consent.html).toContain(`<dd>Claude${"x".repeat(74)}</dd>`);
  expect(consent.html).not.toContain("\u202E");

  const own = await env.AUTH_DB.prepare("select o.id from organization o join member m on m.organizationId = o.id join user u on u.id = m.userId where u.email = 'admin@example.com'").first<{ id: string }>();
  const snapshot = () =>
    env.AUTH_DB.batch(["user", "organization", "member", "invitation", "oauthClient", "oauthConsent", "session"].map((table) => env.AUTH_DB.prepare(`select * from "${table}" order by id`))).then((all) => JSON.stringify(all.map((r) => r.results)));
  const before = await snapshot();
  const closed = [
    "organization/invite-member", "organization/invite-member/", "organization/accept-invitation", "organization/add-member",
    "organization/update-member-role", "organization/remove-member", "organization/update", "organization/delete",
    "organization/leave", "organization/set-active", "organization/create", "organization/list-members", "organization/get-full-organization",
    "oauth2/create-client", "oauth2/update-client", "oauth2/delete-client", "oauth2/client/rotate-secret", "oauth2/consent", "oauth2/continue",
    "admin/oauth2/create-client", "admin/oauth2/update-client", "oauth2/register/", "sign-in/social", "sign-up/email", "update-user",
    "delete-user", "link-social", "change-email", "get-session", "list-sessions", "get-access-token", "token",
  ];
  for (const path of closed) {
    for (const method of ["GET", "POST"]) {
      const response = await exports.default!.fetch(`${ORIGIN}/api/auth/${path}`, {
        method,
        headers: { Cookie: visit.cookies(), Origin: ORIGIN, "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.62" },
        body: method === "POST" ? JSON.stringify({ email: "b@example.com", role: "owner", organizationId: own!.id, data: { slug: "personal-victim" }, name: "x", redirect_uris: [REDIRECT] }) : undefined,
      });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
  }
  expect(await snapshot()).toBe(before);

  // Every endpoint the discovery document advertises is still reachable.
  const metadata = await (await exports.default!.fetch(`${ORIGIN}/.well-known/oauth-authorization-server/api/auth`)).json<Record<string, unknown>>();
  for (const [key, url] of Object.entries(metadata)) {
    if (!/(_endpoint|_uri)$/.test(key)) continue;
    const get = await exports.default!.fetch(url as string, { headers: { "cf-connecting-ip": "198.51.100.63" }, redirect: "manual" });
    const post = await exports.default!.fetch(url as string, { method: "POST", headers: { "cf-connecting-ip": "198.51.100.63", "Content-Type": "application/x-www-form-urlencoded" }, body: "", redirect: "manual" });
    expect([get.status, post.status].some((status) => status !== 404), key).toBe(true);
  }
  const error = await exports.default!.fetch(`${ORIGIN}/api/auth/error?error=${encodeURIComponent("<script>1</script>")}&error_description=${encodeURIComponent("<script>2</script>")}`);
  expect(await error.text()).not.toMatch(/<script>[12]/);
});

it("stores no Google tokens, at first sign-in or later ones", async () => {
  const stored = await env.AUTH_DB.prepare("select count(*) as accounts, count(accessToken) + count(idToken) + count(refreshToken) as tokens from account").first<{ accounts: number; tokens: number }>();
  expect(stored!.accounts).toBeGreaterThan(0);
  expect(stored!.tokens).toBe(0);
});

it("holds the registration limit against bursts and address rotation", async () => {
  const burst = await Promise.all(Array.from({ length: 20 }, (_, i) => register(`b${i}`, "198.51.100.88")));
  expect(burst.filter((r) => r.status < 300)).toHaveLength(5);
  expect(burst.filter((r) => r.status === 429)).toHaveLength(15);
  // A whole IPv6 /64 counts as one address.
  const rotated: number[] = [];
  for (let i = 1; i <= 6; i++) rotated.push((await register("v6", `2001:db8:1:1::${i}`)).status);
  expect(rotated[5]).toBe(429);
});

it("accepts only safe, exactly matching redirect URIs, and requires PKCE", async () => {
  const attempt = (uri: string, ip: string) =>
    exports.default!.fetch(`${ORIGIN}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify({ client_name: "r", redirect_uris: [uri], token_endpoint_auth_method: "none" }),
    });
  const unsafe = ["http://evil.example/cb", "javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "https://a@evil.example/cb", "https://evil.example/cb#frag"];
  for (const [i, uri] of unsafe.entries()) expect((await attempt(uri, `203.0.113.${i}`)).status, uri).toBe(400);

  const wild = (await (await attempt("https://*.example/cb", "203.0.113.20")).json<{ client_id: string }>()).client_id;
  const exact = (await (await register("exact", "203.0.113.21")).json<{ client_id: string }>()).client_id;
  const authorize = async (client_id: string, redirect_uri: string, pkce: Record<string, string> = { code_challenge: "x".repeat(43), code_challenge_method: "S256" }) => {
    const query = new URLSearchParams({ client_id, redirect_uri, response_type: "code", scope: "openid", state: "s", resource: `${ORIGIN}/mcp`, ...pkce });
    return (await browser("203.0.113.22")(`/api/auth/oauth2/authorize?${query}`)).headers.get("location") ?? "";
  };
  for (const [client, uri] of [[exact, `${REDIRECT}/x`], [exact, `${REDIRECT}?a=1`], [exact, "https://evil.example/callback"], [exact, "http://localhost.evil.example:3000/callback"], [wild, "https://evil.example/cb"]]) {
    expect(await authorize(client, uri), uri).toContain("/api/auth/error?");
  }
  expect(await authorize(exact, REDIRECT, {})).toContain("error=invalid_request");
  expect(await authorize(exact, REDIRECT, { code_challenge: "x".repeat(43), code_challenge_method: "plain" })).toContain("error=invalid_request");
});
