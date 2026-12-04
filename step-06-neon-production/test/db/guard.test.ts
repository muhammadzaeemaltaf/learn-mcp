import { expect, it } from "vitest";
import { checkTestDatabase } from "./guard";

const url = (host: string, query = "") => `postgresql://u:p@${host}/db${query}`;
const env = { TEST_DATABASE_URL: url("ep-test.x.neon.tech"), BLOCKED_DB_HOSTS: "ep-dev-pooler.x.neon.tech, EP-live.x.neon.tech" };

it("allows only a test host that nothing else uses", () => {
  expect(checkTestDatabase(env)).toBe(env.TEST_DATABASE_URL);
  for (const host of ["ep-dev.x.neon.tech", "ep-dev-pooler.x.neon.tech", "ep-live.x.neon.tech", "EP-LIVE-pooler.x.neon.tech."]) {
    expect(() => checkTestDatabase({ ...env, TEST_DATABASE_URL: url(host) }), host).toThrow("blocked");
  }
  expect(() => checkTestDatabase(env, { DATABASE_URL: url("ep-test-pooler.x.neon.tech") })).toThrow("blocked");
  expect(() => checkTestDatabase(env, { MIGRATION_DATABASE_URL: url("ep-test.x.neon.tech") })).toThrow("blocked");
});

it("refuses when a setting is missing or the host is disguised", () => {
  expect(() => checkTestDatabase({})).toThrow();
  expect(() => checkTestDatabase({ ...env, BLOCKED_DB_HOSTS: "ep-dev.x.neon.tech" })).toThrow();
  for (const bad of [url("ep-test.x.neon.tech", "?host=ep-live.x.neon.tech"), url("ep-test.x.neon.tech", "?options=endpoint%3Dep-live"), url("ep%2Dlive.x.neon.tech")]) {
    expect(() => checkTestDatabase({ ...env, TEST_DATABASE_URL: bad }), bad).toThrow("cannot be checked");
  }
});
