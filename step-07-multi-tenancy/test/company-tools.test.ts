// The company tools through /mcp, with the local test D1 and a local KV: no Neon.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, rpc } from "./mcp-call";
import { signedInMember } from "./token";

let people: Awaited<ReturnType<typeof signedInMember>>;
beforeAll(async () => {
  people = await signedInMember();
});

type Reply = { result: { isError?: boolean; content: { text: string }[]; structuredContent?: any } }; // any: each tool has its own shape
const run = async (token: string, name: string, args: object) => {
  const response = await callTool(token, name, args);
  return { status: response.status, ...(await response.json<Reply>()).result };
};
const count = async (sql: string, ...binds: unknown[]) => (await env.AUTH_DB.prepare(sql).bind(...binds).first<{ n: number }>())!.n;

describe("admin tools refuse members, in the reply", () => {
  it.each([
    ["update_company_settings", { currency: "USD" }],
    ["invite_member", { email: "new@example.com" }],
    ["remove_member", { email: "someone@example.com" }],
  ])("%s", async (name, args) => {
    const member = await people.join(`u20-${name}`, `o20-${name}`, "member");
    const result = await run(member, name, args);
    expect(result.status).toBe(200);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("403 Forbidden: only company admins can");
  });
});

describe("no tool accepts a company, a person or a tier", () => {
  it.each([
    ["list_my_companies", { tier: "enterprise" }],
    ["get_company_settings", { org_id: "org-2" }],
    ["update_company_settings", { currency: "USD", org_id: "org-2" }],
    ["invite_member", { email: "new@example.com", user_id: "user-2" }],
    ["remove_member", { email: "someone@example.com", orgId: "org-2" }],
  ])("%s refuses stray arguments", async (name, args) => {
    const admin = await people.join(`u21-${name}`, `o21-${name}`, "admin");
    const result = await run(admin, name, args);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Unrecognized key");
  });
});

it("list_my_companies shows every company, marks the one this token works in, and says to reconnect", async () => {
  const first = await people.join("user-22", "org-22a", "admin");
  await people.join("user-22", "org-22b", "member");
  const result = await run(first, "list_my_companies", {});
  expect(result.structuredContent.companies).toEqual([
    { name: "org-22a", role: "admin", current: true },
    { name: "org-22b", role: "member", current: false },
  ]);
  expect(result.structuredContent.switchHint).toMatch(/connect again/);
});

describe("invite_member", () => {
  it("creates one open invitation with an accept link, and gives the same one when asked again", async () => {
    const admin = await people.join("user-23", "org-23", "admin");
    const first = await run(admin, "invite_member", { email: "New@Example.com", role: "member" });
    expect(first.isError).toBeUndefined();
    const { invitation } = first.structuredContent;
    expect(invitation).toMatchObject({ email: "new@example.com", role: "member", status: "pending" });
    expect(invitation.accept_link).toMatch(/^http:\/\/localhost:8787\/accept-invitation\?invitation=[\w-]+$/);
    expect(await count("select count(*) as n from invitation where organizationId = ? and inviterId = ?", "org-23", "user-23")).toBe(1);

    const again = await run(admin, "invite_member", { email: "new@example.com", role: "member" });
    expect(again.structuredContent.invitation.accept_link).toBe(invitation.accept_link);
    expect(await count("select count(*) as n from invitation where organizationId = ?", "org-23")).toBe(1);
  });
  it("refuses someone who is already a member", async () => {
    const admin = await people.join("user-24", "org-24", "admin");
    const result = await run(admin, "invite_member", { email: "user-24@example.com" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("already a member");
  });
  it("refuses a bad email or a role that does not exist", async () => {
    const admin = await people.join("user-25", "org-25", "admin");
    expect((await run(admin, "invite_member", { email: "not an email" })).isError).toBe(true);
    expect((await run(admin, "invite_member", { email: "x@example.com", role: "owner" })).isError).toBe(true);
  });
});

describe("remove_member", () => {
  it("removes the member, deletes this company's saved sign-ins only, and the next call gets a 403", async () => {
    const admin = await people.join("user-26", "org-26", "admin");
    const member = await people.join("user-27", "org-26", "member");
    await env.AUTH_DB.prepare("insert into oauthClient (id, clientId, redirectUris) values ('c-26', 'client-26', '[]')").run();
    const now = new Date().toISOString();
    for (const [id, org] of [["rt-here", "org-26"], ["rt-other", "org-elsewhere"]]) {
      await env.AUTH_DB.prepare("insert into oauthRefreshToken (id, token, clientId, userId, referenceId, scopes, expiresAt, createdAt) values (?, ?, 'client-26', 'user-27', ?, 'openid', ?, ?)")
        .bind(id, `tok-${id}`, org, now, now).run();
      await env.AUTH_DB.prepare("insert into oauthConsent (id, clientId, userId, referenceId, scopes, createdAt, updatedAt) values (?, 'client-26', 'user-27', ?, 'openid', ?, ?)")
        .bind(`co-${id}`, org, now, now).run();
    }
    expect((await rpc(member, "tools/list", {})).status).toBe(200);

    const result = await run(admin, "remove_member", { email: "user-27@example.com" });
    expect(result.isError).toBeUndefined();
    expect(await count("select count(*) as n from member where organizationId = ? and userId = ?", "org-26", "user-27")).toBe(0);
    expect((await rpc(member, "tools/list", {})).status).toBe(403);
    expect(await count("select count(*) as n from oauthRefreshToken where userId = 'user-27' and referenceId = 'org-26'")).toBe(0);
    expect(await count("select count(*) as n from oauthConsent where userId = 'user-27' and referenceId = 'org-26'")).toBe(0);
    // The same person's sign-in for another company is untouched.
    expect(await count("select count(*) as n from oauthRefreshToken where id = 'rt-other'")).toBe(1);
    expect(await count("select count(*) as n from oauthConsent where id = 'co-rt-other'")).toBe(1);
  });
  it("refuses removing yourself", async () => {
    const admin = await people.join("user-28", "org-28", "admin");
    const result = await run(admin, "remove_member", { email: "user-28@example.com" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/yourself/);
    expect(await count("select count(*) as n from member where organizationId = 'org-28'")).toBe(1);
  });
  it("gives the same answer for an unknown email and for a member of another company only", async () => {
    const admin = await people.join("user-29", "org-29", "admin");
    await people.join("user-30", "org-30", "member");
    const unknown = await run(admin, "remove_member", { email: "nobody@example.com" });
    const elsewhere = await run(admin, "remove_member", { email: "user-30@example.com" });
    expect(unknown.isError && elsewhere.isError).toBe(true);
    expect(elsewhere.content[0].text).toBe(unknown.content[0].text);
    expect(await count("select count(*) as n from member where organizationId = 'org-30'")).toBe(1);
  });
  it("removes someone from one company without touching their other company", async () => {
    const admin = await people.join("user-31", "org-31b", "admin");
    const inA = await people.join("user-32", "org-31a", "member");
    const inB = await people.join("user-32", "org-31b", "member");
    await run(admin, "remove_member", { email: "user-32@example.com" });
    expect((await rpc(inB, "tools/list", {})).status).toBe(403);
    expect((await rpc(inA, "tools/list", {})).status).toBe(200);
  });
});
