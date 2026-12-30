import { describe, expect, it } from "vitest";
import { hasRole, resolveTenant, type TenantDb } from "../src/tenant";

// A fake D1 that records what was bound and answers with one row (or none).
function fakeDb(row: { role: string; tier: string | null; hyperdrive_binding?: string | null } | null) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => {
        calls.push({ sql, args });
        return { first: async () => row };
      },
    }),
  } as unknown as TenantDb;
  return { db, calls };
}

const claims = { userId: "user-1", orgId: "org-1" };

describe("resolveTenant", () => {
  it("returns the company, person, role, tier and a request ID for a member", async () => {
    const { db } = fakeDb({ role: "admin", tier: null });
    const ctx = await resolveTenant(db, claims);
    expect(ctx).toMatchObject({ orgId: "org-1", userId: "user-1", role: "admin", tier: "shared" });
    expect(ctx?.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });
  it("gives each request its own ID", async () => {
    const { db } = fakeDb({ role: "member", tier: null });
    expect((await resolveTenant(db, claims))?.requestId).not.toBe((await resolveTenant(db, claims))?.requestId);
  });
  it("returns nothing for someone who is not a member", async () => {
    expect(await resolveTenant(fakeDb(null).db, claims)).toBeNull();
  });
  it("treats a company with no tenants row as shared, and reads an enterprise row", async () => {
    expect((await resolveTenant(fakeDb({ role: "member", tier: null }).db, claims))?.tier).toBe("shared");
    expect((await resolveTenant(fakeDb({ role: "member", tier: "shared" }).db, claims))?.tier).toBe("shared");
    expect((await resolveTenant(fakeDb({ role: "member", tier: "enterprise" }).db, claims))?.tier).toBe("enterprise");
  });
  it("carries the binding an enterprise row names, and none for a shared company", async () => {
    const enterprise = await resolveTenant(fakeDb({ role: "member", tier: "enterprise", hyperdrive_binding: "HYPERDRIVE_ENTERPRISE" }).db, claims);
    expect(enterprise).toMatchObject({ tier: "enterprise", hyperdriveBinding: "HYPERDRIVE_ENTERPRISE" });
    expect((await resolveTenant(fakeDb({ role: "member", tier: null }).db, claims))?.hyperdriveBinding).toBeNull();
  });
  it("refuses a tier it does not know instead of guessing", async () => {
    await expect(resolveTenant(fakeDb({ role: "member", tier: "platinum" }).db, claims)).rejects.toThrow();
  });
  it("asks about the token's user and company only, as bound values", async () => {
    const { db, calls } = fakeDb({ role: "member", tier: null });
    await resolveTenant(db, { userId: "user-1", orgId: "org-1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(["user-1", "org-1"]);
    expect(calls[0].sql).not.toContain("user-1");
    expect(calls[0].sql).not.toContain("org-1");
  });
});

describe("hasRole", () => {
  it("matches one of several comma-separated roles", () => {
    expect(hasRole({ role: "member,admin" }, "admin", "owner")).toBe(true);
    expect(hasRole({ role: "owner" }, "admin", "owner")).toBe(true);
    expect(hasRole({ role: "member" }, "admin", "owner")).toBe(false);
    expect(hasRole({ role: "administrator" }, "admin")).toBe(false);
  });
});
