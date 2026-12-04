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
    throw new Error("Put TEST_DATABASE_URL and BLOCKED_DB_HOSTS (the dev, dev-step-06, step-05 and step-06 hosts) in .dev.vars.test.");
  }
  for (const vars of others) {
    for (const used of [vars.DATABASE_URL, vars.MIGRATION_DATABASE_URL]) if (used) blocked.push(hostOf(used));
  }
  if (blocked.includes(hostOf(url))) throw new Error("TEST_DATABASE_URL points at a blocked host. Use the test branch.");
  return url;
}

export function testDatabaseUrl() {
  const read = (name: string) => {
    const path = join(import.meta.dirname, "../..", name);
    return existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
  };
  // .dev.vars.migrate may be pointed at dev-step-06 or step-06, never at test-step-06.
  return checkTestDatabase(read(".dev.vars.test"), read(".dev.vars"), read(".dev.vars.migrate"));
}
