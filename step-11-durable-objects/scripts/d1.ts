// Runs one statement on this step's sign-in database with `cf d1 query`, which wants the ID, not the binding name.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

export function queryAuthDb(where: "--local" | "--remote", sql: string) {
  const id = /AUTH_DB: bindings\.d1\(\{[^}]*\bid: "([^"]+)"/.exec(readFileSync(join(root, "cloudflare.config.ts"), "utf8"))?.[1];
  if (!id) throw new Error("No AUTH_DB id in cloudflare.config.ts.");
  // cf has no --remote flag: remote is what it does without --local.
  const flags = where === "--local" ? ["--local"] : [];
  return spawnSync(process.execPath, [join(root, "node_modules/cf/bin/cf"), "d1", "raw", id, ...flags, "--sql", sql], { cwd: root, encoding: "utf8" });
}
