import { describe, expect, it } from "vitest";
import { decideAccept, NOT_FOR_YOU, removalBlocked } from "../src/members";

const now = new Date("2026-12-05T12:00:00Z");
const open = { status: "pending", expiresAt: "2026-12-07T12:00:00Z", email: "Ana@Example.com" };
const ana = { email: "ana@example.com", emailVerified: true };

describe("decideAccept", () => {
  it("accepts a pending invitation for the verified, matching email, ignoring capital letters", () => {
    expect(decideAccept(open, ana, now)).toEqual({ ok: true });
    expect(decideAccept({ ...open, email: " ana@example.com " }, { ...ana, email: "ANA@EXAMPLE.COM" }, now)).toEqual({ ok: true });
  });
  it("refuses an unverified email even when it matches", () => {
    expect(decideAccept(open, { ...ana, emailVerified: false }, now)).toEqual({ ok: false, reason: NOT_FOR_YOU });
  });
  it("refuses a different email, including aliases, with a text that never shows the invited address", () => {
    for (const email of ["luis@example.com", "ana+x@example.com", "a.na@example.com"]) {
      const result = decideAccept(open, { ...ana, email }, now);
      expect(result).toEqual({ ok: false, reason: NOT_FOR_YOU });
    }
    expect(NOT_FOR_YOU.toLowerCase()).not.toContain("ana@");
  });
  it("refuses a missing, used or expired invitation", () => {
    expect(decideAccept(null, ana, now).ok).toBe(false);
    expect(decideAccept({ ...open, status: "accepted" }, ana, now).ok).toBe(false);
    expect(decideAccept({ ...open, status: "canceled" }, ana, now).ok).toBe(false);
    expect(decideAccept({ ...open, expiresAt: "2026-12-05T12:00:00Z" }, ana, now).ok).toBe(false);
    expect(decideAccept({ ...open, expiresAt: now.getTime() - 1 }, ana, now).ok).toBe(false);
  });
});

describe("removalBlocked", () => {
  const me = { userId: "u1" };
  const members = [{ role: "admin" }, { role: "member" }, { role: "member,admin" }];
  it("lets an admin remove another member", () => {
    expect(removalBlocked(me, { userId: "u2", role: "member" }, members)).toBeNull();
  });
  it("refuses removing yourself", () => {
    expect(removalBlocked(me, { userId: "u1", role: "admin" }, members)).toMatch(/yourself/);
  });
  it("refuses removing the only admin, but allows removing one of several", () => {
    expect(removalBlocked(me, { userId: "u2", role: "admin" }, [{ role: "admin" }, { role: "member" }])).toMatch(/only admin/);
    expect(removalBlocked(me, { userId: "u2", role: "admin" }, members)).toBeNull();
    expect(removalBlocked(me, { userId: "u2", role: "owner" }, [{ role: "owner" }, { role: "member" }])).toMatch(/only admin/);
  });
});
