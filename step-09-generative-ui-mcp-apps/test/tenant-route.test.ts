import { describe, expect, it } from "vitest";
import { routeTenant, TenantRoutingError } from "../src/tenant-route";

const env = {
  HYPERDRIVE: { connectionString: "postgres://shared" },
  HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://enterprise" },
  AUTH_DB: { prepare: () => {} },
};

describe("routeTenant", () => {
  it("sends a shared company to the shared database, whatever binding its row names", () => {
    expect(routeTenant({ tier: "shared", hyperdriveBinding: null }, env).connectionString).toBe("postgres://shared");
    expect(routeTenant({ tier: "shared", hyperdriveBinding: "HYPERDRIVE_ENTERPRISE" }, env).connectionString).toBe("postgres://shared");
  });
  it("sends an enterprise company to the binding its row names", () => {
    expect(routeTenant({ tier: "enterprise", hyperdriveBinding: "HYPERDRIVE_ENTERPRISE" }, env).connectionString).toBe("postgres://enterprise");
  });
  it("never falls back to the shared database for an enterprise company", () => {
    for (const hyperdriveBinding of [null, "", "HYPERDRIVE_MISSING", "hyperdrive_enterprise"]) {
      expect(() => routeTenant({ tier: "enterprise", hyperdriveBinding }, env), String(hyperdriveBinding)).toThrow(TenantRoutingError);
    }
  });
  it("refuses a name that is not a dedicated database binding, even if such a binding exists", () => {
    for (const hyperdriveBinding of ["HYPERDRIVE", "AUTH_DB", "HYPERDRIVE_ENTERPRISE ", "constructor", "__proto__"]) {
      expect(() => routeTenant({ tier: "enterprise", hyperdriveBinding }, env), hyperdriveBinding).toThrow(TenantRoutingError);
    }
  });
  it("refuses a binding that is not a Hyperdrive config, and a missing shared binding", () => {
    expect(() => routeTenant({ tier: "enterprise", hyperdriveBinding: "HYPERDRIVE_OTHER" }, { ...env, HYPERDRIVE_OTHER: "text" })).toThrow(TenantRoutingError);
    expect(() => routeTenant({ tier: "shared", hyperdriveBinding: null }, {})).toThrow(TenantRoutingError);
  });
});
