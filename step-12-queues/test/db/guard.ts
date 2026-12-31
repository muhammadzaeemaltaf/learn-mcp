// The database tests wipe the database they run on. This decides whether they may.
import { existsSync, readFileSync } from "node:fs";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { join } from "node:path";
import { parseEnv } from "node:util";

// Node tries each address for only 250 ms by default, too short for a distant database.
export const CONNECT_ATTEMPT_MS = 3000;
setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_ATTEMPT_MS);

// A branch's direct and pooled hosts are the same database.
const branchOf = (host: string) => host.trim().toLowerCase().replace(/\.$/, "").replace("-pooler.", ".");

function hostOf(url: string) {
  const { hostname, searchParams } = new URL(url);
  // pg lets these override or reroute the host, and decodes an encoded hostname.
  if (searchParams.has("host") || searchParams.has("options") || !/^[a-z0-9.-]+$/i.test(hostname)) {
    throw new Error("Refusing a connection string whose real host cannot be checked.");
  }
  return branchOf(hostname);
}

type Vars = Record<string, string | undefined>;

/** Returns TEST_DATABASE_URL, or throws if it could point at a database in use. */
export function checkTestDatabase(test: Vars, ...others: Vars[]) {
  const url = test.TEST_DATABASE_URL;
  const blocked = (test.BLOCKED_DB_HOSTS ?? "").split(",").filter((host) => host.trim()).map(branchOf);
  if (!url || blocked.length < 2) {
    throw new Error("Put TEST_DATABASE_URL and BLOCKED_DB_HOSTS (the dev, step-05, step-06, step-07, dev-step-07, step-08, dev-step-08, step-09, dev-step-09, step-10, dev-step-10, step-11, dev-step-11, step-12 and dev-step-12 hosts) in .dev.vars.test.");
  }
  // Every database string in the other files is in use (migrate, production, local dev, dedicated), so the tests may not wipe it.
  for (const vars of others) {
    for (const [name, used] of Object.entries(vars)) if (used && /DATABASE_URL|CONNECTION_STRING/.test(name)) blocked.push(hostOf(used));
  }
  if (blocked.includes(hostOf(url))) throw new Error("TEST_DATABASE_URL points at a blocked host. Use the test branch.");
  // The dedicated test branch gets the same rules, and must not be the shared test branch.
  const dedicated = test.TEST_ENTERPRISE_DATABASE_URL;
  if (dedicated) {
    if (blocked.includes(hostOf(dedicated))) throw new Error("TEST_ENTERPRISE_DATABASE_URL points at a blocked host. Use the enterprise test branch.");
    if (hostOf(dedicated) === hostOf(url)) throw new Error("TEST_ENTERPRISE_DATABASE_URL must be a different branch from TEST_DATABASE_URL.");
  }
  return url;
}

export function testDatabaseUrl() {
  const read = (name: string) => {
    const path = join(import.meta.dirname, "../..", name);
    return existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
  };
  // .dev.vars.migrate may be pointed at dev-step-12 or step-12, never at test-step-12.
  return checkTestDatabase(
    read(".dev.vars.test"),
    ...[".dev.vars", ".dev.vars.migrate", ".dev.vars.migrate.prod", ".dev.vars.hyperdrive", ".dev.vars.hyperdrive.prod", ".dev.vars.hyperdrive.enterprise", ".dev.vars.hyperdrive.enterprise.prod"].map(read),
  );
}

/** The dedicated test branch's URL, after every check above has passed (it also may not be blocked or the shared test branch). */
export function testEnterpriseDatabaseUrl() {
  testDatabaseUrl();
  const path = join(import.meta.dirname, "../..", ".dev.vars.test");
  const url = existsSync(path) ? parseEnv(readFileSync(path, "utf8")).TEST_ENTERPRISE_DATABASE_URL : undefined;
  if (!url) throw new Error("Put TEST_ENTERPRISE_DATABASE_URL (the enterprise test branch) in .dev.vars.test.");
  return url;
}
