import { describe, expect, it } from "vitest";
import { buildTenantSql } from "../scripts/tenant-sql";
import { checkTarget, parseBindings, parseOnly, parseTargetArgs, planTargets, SHARED, varNames } from "../scripts/targets";

const shared = "postgresql://owner:pw@ep-shared-host.c-9.aws.neon.tech/neondb?sslmode=require";
const dedicated = "postgresql://owner:pw@ep-dedicated-host.c-9.aws.neon.tech/neondb?sslmode=require";
const env = {
  MIGRATION_DATABASE_URL: shared,
  EXPECTED_DB_HOST: "ep-shared-host",
  MIGRATION_DATABASE_URL_HYPERDRIVE_ENTERPRISE: dedicated,
  EXPECTED_DB_HOST_HYPERDRIVE_ENTERPRISE: "ep-dedicated-host",
};

describe("checkTarget", () => {
  it("accepts a target whose host is the expected one, and returns the host label", () => {
    expect(checkTarget(env, SHARED)).toMatchObject({ target: "shared", label: "ep-shared-host", url: shared });
    expect(checkTarget(env, "HYPERDRIVE_ENTERPRISE").label).toBe("ep-dedicated-host");
  });
  it("stops when the host is not the expected one, naming both hosts and no password", () => {
    const wrong = { ...env, EXPECTED_DB_HOST: "ep-dedicated-host" };
    expect(() => checkTarget(wrong, SHARED)).toThrow(/ep-shared-host.*ep-dedicated-host/);
    try {
      checkTarget(wrong, SHARED);
    } catch (error) {
      expect(String(error)).not.toContain("pw");
    }
  });
  it("refuses a missing connection string, a missing expected host and a pooler host", () => {
    expect(() => checkTarget({ ...env, MIGRATION_DATABASE_URL: undefined }, SHARED)).toThrow("Set MIGRATION_DATABASE_URL");
    expect(() => checkTarget({ ...env, EXPECTED_DB_HOST: undefined }, SHARED)).toThrow("Set EXPECTED_DB_HOST");
    expect(() => checkTarget({ ...env, MIGRATION_DATABASE_URL: shared.replace("ep-shared-host", "ep-shared-host-pooler") }, SHARED)).toThrow("-pooler");
  });
  it("does not repeat a bad connection string in its message", () => {
    expect(() => checkTarget({ ...env, MIGRATION_DATABASE_URL: "not a url secret-pw" }, SHARED)).toThrow("is not a connection string");
    try {
      checkTarget({ ...env, MIGRATION_DATABASE_URL: "not a url secret-pw" }, SHARED);
    } catch (error) {
      expect(String(error)).not.toContain("secret-pw");
    }
  });
  it("accepts only shared or a dedicated binding name", () => {
    expect(() => varNames("HYPERDRIVE")).toThrow();
    expect(() => varNames("AUTH_DB")).toThrow();
    expect(varNames("HYPERDRIVE_ENTERPRISE").url).toBe("MIGRATION_DATABASE_URL_HYPERDRIVE_ENTERPRISE");
  });
});

describe("planTargets", () => {
  it("lists the shared database first, then each binding once", () => {
    expect(planTargets(env, ["HYPERDRIVE_ENTERPRISE", "HYPERDRIVE_ENTERPRISE"]).map((t) => t.target)).toEqual(["shared", "HYPERDRIVE_ENTERPRISE"]);
    expect(planTargets({ MIGRATION_DATABASE_URL: shared, EXPECTED_DB_HOST: "ep-shared-host" }, []).map((t) => t.target)).toEqual(["shared"]);
  });
  it("refuses the whole plan if any one target is wrong, so none is migrated", () => {
    expect(() => planTargets({ ...env, EXPECTED_DB_HOST_HYPERDRIVE_ENTERPRISE: "ep-other" }, ["HYPERDRIVE_ENTERPRISE"])).toThrow(/expected ep-other/);
  });
  it("refuses a tenants row with no connection string, and a connection string with no tenants row", () => {
    expect(() => planTargets({ MIGRATION_DATABASE_URL: shared, EXPECTED_DB_HOST: "ep-shared-host" }, ["HYPERDRIVE_ENTERPRISE"])).toThrow("Set MIGRATION_DATABASE_URL_HYPERDRIVE_ENTERPRISE");
    expect(() => planTargets(env, [])).toThrow("no enterprise company");
  });
});

describe("parseBindings", () => {
  it("reads cf d1 raw's output", () => {
    expect(parseBindings('[{"results":{"columns":["hyperdrive_binding"],"rows":[["HYPERDRIVE_ENTERPRISE"]]},"success":true}]')).toEqual(["HYPERDRIVE_ENTERPRISE"]);
    expect(parseBindings('[{"results":{"columns":["hyperdrive_binding"],"rows":[]},"success":true}]')).toEqual([]);
  });
  it("refuses output it does not understand and bindings that are not dedicated ones", () => {
    expect(() => parseBindings("{}")).toThrow();
    expect(() => parseBindings('[{"results":{"rows":[["HYPERDRIVE"]]}}]')).toThrow();
    expect(() => parseBindings('[{"results":{"rows":[[null]]}}]')).toThrow();
  });
});

describe("buildTenantSql", () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  it("builds the enterprise upsert and the shared reset", () => {
    expect(buildTenantSql(id, "enterprise", "HYPERDRIVE_ENTERPRISE")).toContain(`values ('${id}', 'enterprise', 'HYPERDRIVE_ENTERPRISE')`);
    expect(buildTenantSql(id, "shared")).toBe(`delete from tenants where org_id = '${id}'`);
  });
  it("refuses anything that is not a company ID, a known tier and a dedicated binding", () => {
    expect(() => buildTenantSql("x'; drop table tenants; --", "enterprise", "HYPERDRIVE_ENTERPRISE")).toThrow();
    expect(() => buildTenantSql(id, "enterprise")).toThrow();
    expect(() => buildTenantSql(id, "enterprise", "HYPERDRIVE")).toThrow();
    expect(() => buildTenantSql(id, "enterprise", "HYPERDRIVE_X'; --")).toThrow();
    expect(() => buildTenantSql(id, "platinum", "HYPERDRIVE_ENTERPRISE")).toThrow();
    expect(() => buildTenantSql(id, "shared", "HYPERDRIVE_ENTERPRISE")).toThrow();
  });
});

describe("parseTargetArgs", () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  it("keeps the company id when there is no --target (the shared database)", () => {
    expect(parseTargetArgs([id])).toEqual({ target: SHARED, rest: [id] });
  });
  it("reads --target before or after the company id", () => {
    expect(parseTargetArgs([id, "--target", "HYPERDRIVE_ENTERPRISE"])).toEqual({ target: "HYPERDRIVE_ENTERPRISE", rest: [id] });
    expect(parseTargetArgs(["--target", "HYPERDRIVE_ENTERPRISE", id])).toEqual({ target: "HYPERDRIVE_ENTERPRISE", rest: [id] });
  });
  it("gives an empty target when --target has no value, which checkTarget then refuses", () => {
    expect(parseTargetArgs([id, "--target"]).target).toBe("");
  });
});

describe("--only", () => {
  it("reads one target, in any position, and is absent without the flag", () => {
    expect(parseOnly(["--remote"])).toBeUndefined();
    expect(parseOnly(["--only", "shared"])).toBe("shared");
    expect(parseOnly(["--only", "HYPERDRIVE_ENTERPRISE", "--remote"])).toBe("HYPERDRIVE_ENTERPRISE");
  });
  it("refuses a missing or invalid target", () => {
    for (const args of [["--only"], ["--only", ""], ["--only", "AUTH_DB"], ["--only", "hyperdrive_enterprise"], ["--only", "all"]]) {
      expect(() => parseOnly(args), args.join(" ")).toThrow("--only takes");
    }
  });
  it("one target is checked on its own, so the other's missing variables do not matter, and a wrong host still stops", () => {
    const sharedOnly = { MIGRATION_DATABASE_URL: shared, EXPECTED_DB_HOST: "ep-shared-host" };
    expect(checkTarget(sharedOnly, "shared").label).toBe("ep-shared-host");
    expect(() => checkTarget({ ...sharedOnly, EXPECTED_DB_HOST: "ep-other" }, "shared")).toThrow("Stopped before connecting");
    const dedicatedOnly = { MIGRATION_DATABASE_URL_HYPERDRIVE_ENTERPRISE: dedicated, EXPECTED_DB_HOST_HYPERDRIVE_ENTERPRISE: "ep-dedicated-host" };
    expect(checkTarget(dedicatedOnly, "HYPERDRIVE_ENTERPRISE").label).toBe("ep-dedicated-host");
  });
});
