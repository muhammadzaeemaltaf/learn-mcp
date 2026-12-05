import { describe, expect, it } from "vitest";
import { envelopeOf, TenantEnvelope, tenantKey, tenantObjectName } from "../src/tenant-names";

const a = { orgId: "org-a", userId: "user-1", requestId: "req-1" };
const b = { orgId: "org-b", userId: "user-1", requestId: "req-2" };

describe("tenantKey", () => {
  it("starts with the company and joins the parts", () => {
    expect(tenantKey(a, "settings")).toBe("org:org-a:settings");
    expect(tenantKey(a, "rate", "create_order")).toBe("org:org-a:rate:create_order");
  });
  it("never gives two companies the same key", () => {
    expect(tenantKey(a, "settings")).not.toBe(tenantKey(b, "settings"));
  });
  it("needs a part, and refuses empty or ':' parts that could write into another company's keys", () => {
    expect(() => tenantKey(a)).toThrow();
    expect(() => tenantKey(a, "")).toThrow();
    expect(() => tenantKey(a, "x:org:org-b:settings")).toThrow();
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
    expect(() => tenantKey({ orgId: "org-a:user:u" }, "settings")).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("names a per-person object from the company and the person", () => {
    expect(tenantObjectName(a)).toBe("org:org-a:user:user-1");
  });
  it("names company-wide state from the company alone", () => {
    expect(tenantObjectName(a, "org")).toBe("org:org-a");
    expect(tenantObjectName({ orgId: "org-a" }, "org")).toBe("org:org-a");
  });
  it("refuses a per-person name with no person, and unsafe IDs", () => {
    expect(() => tenantObjectName({ orgId: "org-a" })).toThrow();
    expect(() => tenantObjectName({ orgId: "org-a", userId: "u:1" })).toThrow();
  });
  it("gives the same person in two companies two different objects", () => {
    expect(tenantObjectName(a)).not.toBe(tenantObjectName(b));
  });
});

describe("TenantEnvelope", () => {
  it("accepts the three fields and copies only those from a larger context", () => {
    expect(TenantEnvelope.parse(a)).toEqual(a);
    expect(envelopeOf({ ...a, role: "admin", tier: "shared" } as typeof a)).toEqual(a);
  });
  it("refuses a missing field, an empty one, or an extra one", () => {
    expect(TenantEnvelope.safeParse({ orgId: "org-a", userId: "user-1" }).success).toBe(false);
    expect(TenantEnvelope.safeParse({ ...a, orgId: "" }).success).toBe(false);
    expect(TenantEnvelope.safeParse({ ...a, tier: "enterprise" }).success).toBe(false);
  });
});
