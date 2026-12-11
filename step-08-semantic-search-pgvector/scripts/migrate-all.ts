// Applies db/migrations to the shared database and to every dedicated database listed in the tenants table.
// Every target needs its connection string and the host you expect. All hosts are checked before the first connection.
//   EXPECTED_DB_HOST=ep-... EXPECTED_DB_HOST_HYPERDRIVE_ENTERPRISE=ep-... npm run db:migrate:dev
// --only <shared|HYPERDRIVE_ENTERPRISE> migrates one target, checks only its host and does not read D1 (for a company not in D1 yet).
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { checkTarget, parseBindings, parseOnly, planTargets, type Target } from "./targets.ts";

const where = process.argv[2];
if (where !== "--local" && where !== "--remote") throw new Error("Pass --local (dev: the local D1) or --remote (production: the deployed D1, read only).");

const root = join(import.meta.dirname, "..");
const wrangler = join(root, "node_modules/wrangler/bin/wrangler.js");
const only = parseOnly(process.argv.slice(3));
let targets: Target[];
if (only) {
  targets = [checkTarget(process.env, only)];
} else {
  const listed = spawnSync(
    process.execPath,
    [wrangler, "d1", "execute", "AUTH_DB", where, "--json", "--command", "select distinct hyperdrive_binding from tenants where tier = 'enterprise' order by 1"],
    { cwd: root, encoding: "utf8" },
  );
  if (listed.status !== 0) throw new Error("Could not read the tenants table from D1.");
  targets = planTargets(process.env, parseBindings(listed.stdout.slice(listed.stdout.indexOf("["))));
}

console.log(`Migrating ${targets.length} database(s), all hosts checked:`);
for (const { target, label } of targets) console.log(`  ${target}: ${label}`);

for (const { target, label, url } of targets) {
  console.log(`\n== ${target} (${label})`);
  // migrate.ts prints the host first and stops before connecting if it is not EXPECTED_DB_HOST.
  const run = spawnSync(process.execPath, ["--network-family-autoselection-attempt-timeout=3000", join(root, "scripts/migrate.ts")], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, MIGRATION_DATABASE_URL: url, EXPECTED_DB_HOST: label },
  });
  if (run.status !== 0) throw new Error(`Migration failed on ${target}. Later targets were not touched.`);
}
console.log("\nAll targets done.");
