import { env, exports } from "cloudflare:workers";
import { generateKeyPair } from "jose";
import { beforeAll, expect, it, vi } from "vitest";
import { authenticate } from "../src/mcp-auth";
import { ORIGIN, signedInMember } from "./token";

let token: Awaited<ReturnType<typeof signedInMember>>["token"];
beforeAll(async () => ({ token } = await signedInMember()));

const request = (jwt?: string, scheme = "Bearer") =>
  new Request(`${ORIGIN}/mcp`, { method: "POST", headers: jwt ? { Authorization: `${scheme} ${jwt}` } : {} });
const send = (jwt?: string) => exports.default!.fetch(request(jwt));

it("answers a missing token with 401 and where to discover sign-in", async () => {
  const response = await send();
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
  expect(response.headers.get("access-control-expose-headers")).toBe("WWW-Authenticate");
  const preflight = await exports.default!.fetch(`${ORIGIN}/mcp`, { method: "OPTIONS", headers: { Host: "localhost:8787" } });
  expect(preflight.status).toBeLessThan(300);
});

it("refuses every token that was not issued for this server", async () => {
  const other = (await generateKeyPair("EdDSA", { crv: "Ed25519" })).privateKey;
  const bad = [
    "not-a-token",
    await token({ audience: "https://other.example/mcp" }),
    await token({ issuer: "https://other.example/api/auth" }),
    await token({ expires: "-1m" }),
    await token({ typ: "JWT" }),
    await token({ claims: { org_id: undefined } }),
    await token({ key: other }),
  ];
  for (const jwt of bad) {
    const response = await send(jwt);
    expect(response.status, jwt).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
  }
  expect(((await authenticate(request(await token(), "DPoP"))) as Response).status).toBe(401);
});

it("takes the company from the token and the role from D1 on every request, in one query", async () => {
  const jwt = await token({ claims: { role: "owner" } });
  const first = await authenticate(request(jwt));
  expect(first).toMatchObject({ clientId: "client-1", extra: { userId: "user-1", orgId: "org-1", role: "admin" } });

  await env.AUTH_DB.prepare("update member set role = 'member' where id = 'member-1'").run();
  const prepare = vi.spyOn(env.AUTH_DB, "prepare");
  expect(await authenticate(request(jwt))).toMatchObject({ extra: { role: "member" } });
  // The key set is cached by now, so only the membership (and the company's tier) is read, in one query.
  const queries = prepare.mock.calls.map(([sql]) => sql.replace(/\s+/g, " ").trim());
  expect(queries).toHaveLength(1);
  expect(queries[0]).toMatch(/^select m\.role, t\.tier, t\.hyperdrive_binding from member m left join tenants t .* where m\.userId = \? and m\.organizationId = \?$/);
  prepare.mockRestore();

  // A company the user does not belong to, then removal from their own.
  expect((await send(await token({ claims: { org_id: "org-other" } }))).status).toBe(403);
  await env.AUTH_DB.prepare("delete from member where id = 'member-1'").run();
  expect((await send(jwt)).status).toBe(403);
});

it("reports a database failure without leaking it", async () => {
  const jwt = await token();
  await authenticate(request(jwt));
  const spy = vi.spyOn(env.AUTH_DB, "prepare").mockImplementation(() => {
    throw new Error("D1 exploded: secret detail");
  });
  const response = await send(jwt);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("exploded");
  spy.mockRestore();
});
