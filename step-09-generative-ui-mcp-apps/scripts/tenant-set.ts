// Operator script: puts a company on the shared or the enterprise tier in D1. Never a tool.
//   npm run tenant:set -- <company id> enterprise HYPERDRIVE_ENTERPRISE --local            (shows what it would do)
//   npm run tenant:set -- <company id> enterprise HYPERDRIVE_ENTERPRISE --local --yes
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { queryAuthDb } from "./d1.ts";
import { parseRows } from "./targets.ts";
import { buildTenantSql } from "./tenant-sql.ts";

const args = process.argv.slice(2);
const flags = args.filter((arg) => arg.startsWith("--"));
const [orgId = "", tier = "", binding] = args.filter((arg) => !arg.startsWith("--"));
const where = flags.includes("--remote") ? "--remote" : flags.includes("--local") ? "--local" : "";
if (!where) throw new Error("Pass --local or --remote.");
const sql = buildTenantSql(orgId, tier, binding);

const root = join(import.meta.dirname, "..");
// The binding must be declared in cloudflare.config.ts, or the router could never find it.
if (binding && !readFileSync(join(root, "cloudflare.config.ts"), "utf8").includes(`${binding}: bindings.hyperdrive(`)) {
  throw new Error(`${binding} is not declared in cloudflare.config.ts.`);
}

const exists = queryAuthDb(where, `select id from organization where id = '${orgId}'`);
if (exists.status !== 0 || parseRows(exists.stdout).length === 0) throw new Error("That company is not in the organization table of this D1 database.");

console.log(`${where === "--remote" ? "REMOTE" : "Local"} D1 will run:\n  ${sql}`);
if (!flags.includes("--yes")) {
  console.log("Nothing changed. Add --yes to run it.");
} else {
  if (queryAuthDb(where, sql).status !== 0) throw new Error("The statement failed.");
  console.log("Done.");
}
