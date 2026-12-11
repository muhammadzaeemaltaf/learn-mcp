// Operator script: puts a company on the shared or the enterprise tier in D1. Never a tool.
//   npm run tenant:set -- <company id> enterprise HYPERDRIVE_ENTERPRISE --local            (shows what it would do)
//   npm run tenant:set -- <company id> enterprise HYPERDRIVE_ENTERPRISE --local --yes
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildTenantSql } from "./tenant-sql.ts";

const args = process.argv.slice(2);
const flags = args.filter((arg) => arg.startsWith("--"));
const [orgId = "", tier = "", binding] = args.filter((arg) => !arg.startsWith("--"));
const where = flags.includes("--remote") ? "--remote" : flags.includes("--local") ? "--local" : "";
if (!where) throw new Error("Pass --local or --remote.");
const sql = buildTenantSql(orgId, tier, binding);

const root = join(import.meta.dirname, "..");
// The binding must be declared in wrangler.jsonc, or the router could never find it.
if (binding && !readFileSync(join(root, "wrangler.jsonc"), "utf8").includes(`"binding": "${binding}"`)) {
  throw new Error(`${binding} is not declared in wrangler.jsonc.`);
}
const wrangler = join(root, "node_modules/wrangler/bin/wrangler.js");
const d1 = (command: string) => spawnSync(process.execPath, [wrangler, "d1", "execute", "AUTH_DB", where, "--json", "--command", command], { cwd: root, encoding: "utf8" });

const exists = d1(`select id from organization where id = '${orgId}'`);
if (exists.status !== 0 || !/"id"/.test(exists.stdout)) throw new Error("That company is not in the organization table of this D1 database.");

console.log(`${where === "--remote" ? "REMOTE" : "Local"} D1 will run:\n  ${sql}`);
if (!flags.includes("--yes")) {
  console.log("Nothing changed. Add --yes to run it.");
} else {
  if (d1(sql).status !== 0) throw new Error("The statement failed.");
  console.log("Done.");
}
