// The accept page: a signed-in Google account whose verified email matches the invitation, and nobody else.
import { env, exports } from "cloudflare:workers";
import { serializeSignedCookie } from "better-call";
import { beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "../src/auth";
import { signedInMember } from "./token";

const ORIGIN = "http://localhost:8787";
let people: Awaited<ReturnType<typeof signedInMember>>;
beforeAll(async () => {
  people = await signedInMember();
});

// A real Better Auth session for the user, as the cookie the browser would send.
async function sessionCookie(userId: string) {
  const context = await (await createAuth()).$context;
  const session = await context.internalAdapter.createSession(userId);
  return (await serializeSignedCookie(context.authCookies.sessionToken.name, session.token, context.secret)).split(";")[0];
}

const count = async (sql: string, ...binds: unknown[]) => (await env.AUTH_DB.prepare(sql).bind(...binds).first<{ n: number }>())!.n;

// An invitation for `email` into `org`, and a signed-in user.
async function setup(n: string, invited: string, opts: { signedInAs?: string; verified?: boolean; expires?: Date; status?: string } = {}) {
  const org = `org-acc-${n}`;
  await people.join(`inviter-${n}`, org, "admin");
  const id = `inv-${n}`;
  await env.AUTH_DB.prepare("insert into invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) values (?, ?, ?, 'member', ?, ?, ?, ?)")
    .bind(id, org, invited, opts.status ?? "pending", (opts.expires ?? new Date(Date.now() + 86_400_000)).toISOString(), new Date().toISOString(), `inviter-${n}`).run();
  let cookie = "";
  if (opts.signedInAs) {
    await env.AUTH_DB.prepare("insert or ignore into user (id, name, email, emailVerified, createdAt, updatedAt) values (?1, ?1, ?2, ?3, ?4, ?4)")
      .bind(`guest-${n}`, opts.signedInAs, opts.verified === false ? 0 : 1, new Date().toISOString()).run();
    // Signing in gives every user a company of their own, as the real sign-in does.
    await env.AUTH_DB.prepare("insert into organization (id, name, slug, createdAt) values (?1, ?1, ?1, ?2)").bind(`personal-${n}`, new Date().toISOString()).run();
    await env.AUTH_DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?1, ?2, ?3, 'admin', ?4)").bind(`pm-${n}`, `personal-${n}`, `guest-${n}`, new Date().toISOString()).run();
    cookie = await sessionCookie(`guest-${n}`);
  }
  return { id, org, cookie, user: `guest-${n}` };
}

const get = (id: string, cookie = "") => exports.default!.fetch(`${ORIGIN}/accept-invitation?invitation=${id}`, { headers: { Host: "localhost:8787", Cookie: cookie } });
const post = (id: string, cookie: string, { csrf = "tok", origin = ORIGIN, formCsrf }: { csrf?: string; origin?: string; formCsrf?: string } = {}) =>
  exports.default!.fetch(`${ORIGIN}/accept-invitation`, {
    method: "POST",
    headers: { Host: "localhost:8787", Origin: origin, Cookie: `${cookie}; __Host-csrf=${csrf}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ invitation: id, csrf: formCsrf ?? csrf }),
    redirect: "manual",
  });

describe("signed out", () => {
  it("shows a Google button and nothing about the invitation", async () => {
    const { id } = await setup("out", "ana@example.com");
    const page = await (await get(id)).text();
    expect(page).toContain("Continue with Google");
    expect(page).not.toContain("ana@example.com");
    expect(page).not.toContain("org-acc-out");
  });
});

it("sends a signed-out visitor to Google and back to this page", async () => {
  const { id } = await setup("goog", "ana-goog@example.com");
  const response = await post(id, "x=1");
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toContain("accounts.google.com");
  expect(decodeURIComponent(response.headers.get("location")!)).not.toContain("ana-goog");
});

describe("signed in with the invited, verified email", () => {
  it("offers to join, then adds the member once and closes the invitation", async () => {
    const { id, org, cookie, user } = await setup("ok", "Ana-OK@Example.com", { signedInAs: "ana-ok@example.com" });
    const page = await (await get(id, cookie)).text();
    expect(page).toContain("Join");
    expect(page).toContain(org);

    const done = await post(id, cookie);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("You are now a member");
    expect(await count("select count(*) as n from member where organizationId = ? and userId = ?", org, user)).toBe(1);
    expect(await count("select count(*) as n from invitation where id = ? and status = 'accepted'", id)).toBe(1);

    // A second click, or a second tab, changes nothing.
    const again = await post(id, cookie);
    expect(again.status).toBe(403);
    expect(await count("select count(*) as n from member where organizationId = ? and userId = ?", org, user)).toBe(1);
  });
});

describe("refused", () => {
  // Each case has its own addresses, because a user's email is unique.
  const refusals: [string, (n: string) => { invited: string; options: Parameters<typeof setup>[2] }][] = [
    ["a different email", (n) => ({ invited: `ana-${n}@example.com`, options: { signedInAs: `luis-${n}@example.com` } })],
    ["an unverified email, even when it matches", (n) => ({ invited: `ana-${n}@example.com`, options: { signedInAs: `ana-${n}@example.com`, verified: false } })],
    ["an expired invitation", (n) => ({ invited: `ana-${n}@example.com`, options: { signedInAs: `ana-${n}@example.com`, expires: new Date(Date.now() - 1000) } })],
    ["an invitation that was already used", (n) => ({ invited: `ana-${n}@example.com`, options: { signedInAs: `ana-${n}@example.com`, status: "accepted" } })],
  ];
  it.each(refusals)("%s", async (name, make) => {
    const n = name.split(" ")[1] + name.length;
    const { invited, options } = make(n);
    const { id, org, cookie, user } = await setup(n, invited, options);
    for (const response of [await get(id, cookie), await post(id, cookie)]) {
      expect(response.status).toBe(403);
      const body = (await response.text()).toLowerCase();
      expect(body).not.toContain(invited);
      expect(body).not.toContain(org);
    }
    expect(await count("select count(*) as n from member where organizationId = ? and userId = ?", org, user)).toBe(0);
  });

  it("a form without the matching CSRF token, or from another origin", async () => {
    const { id, org, cookie, user } = await setup("csrf", "ana-csrf@example.com", { signedInAs: "ana-csrf@example.com" });
    expect((await post(id, cookie, { formCsrf: "other" })).status).toBe(403);
    expect((await post(id, cookie, { origin: "https://evil.example" })).status).toBe(403);
    expect(await count("select count(*) as n from member where organizationId = ? and userId = ?", org, user)).toBe(0);
  });
});
