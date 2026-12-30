// Pure: the guard reads strings only and never connects.
import { describe, expect, it } from "vitest";
import { checkTestDatabase } from "./guard";

const url = (host: string) => `postgresql://u:p@${host}/db`;
const test = {
  TEST_DATABASE_URL: url("ep-test-shared.x.neon.tech"),
  TEST_ENTERPRISE_DATABASE_URL: url("ep-test-ent.x.neon.tech"),
  BLOCKED_DB_HOSTS: "ep-prod-shared.x.neon.tech, ep-dev-shared.x.neon.tech",
};

describe("the dedicated test branch", () => {
  it("is accepted when it is its own branch and in no one's use", () => {
    expect(checkTestDatabase(test, { MIGRATION_DATABASE_URL: url("ep-dev-shared.x.neon.tech") })).toBe(test.TEST_DATABASE_URL);
  });
  it("is refused when it is on the blocked list, or is the shared test branch", () => {
    expect(() => checkTestDatabase({ ...test, TEST_ENTERPRISE_DATABASE_URL: url("ep-prod-shared-pooler.x.neon.tech") })).toThrow("blocked");
    expect(() => checkTestDatabase({ ...test, TEST_ENTERPRISE_DATABASE_URL: url("ep-test-shared-pooler.x.neon.tech") })).toThrow("different branch");
  });
  it("is refused when a file for production, migrations or local dev uses it, under any variable name", () => {
    for (const name of ["MIGRATION_DATABASE_URL_HYPERDRIVE_ENTERPRISE", "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE", "DATABASE_URL"]) {
      expect(() => checkTestDatabase(test, { [name]: url("ep-test-ent.x.neon.tech") }), name).toThrow("blocked");
    }
  });
  it("blocks the shared test branch when any other file uses it", () => {
    expect(() => checkTestDatabase(test, { CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: url("ep-test-shared.x.neon.tech") })).toThrow("blocked");
  });
});
