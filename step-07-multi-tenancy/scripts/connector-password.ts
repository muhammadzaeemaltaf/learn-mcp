// Gives stockroom_connector a new password on the branch in .dev.vars.migrate, and saves that
// role's connection string to a git-ignored file. Prints no password and no connection string.
//   npm run db:connector                                  the shared database  -> .dev.vars.hyperdrive
//   npm run db:connector -- --target HYPERDRIVE_ENTERPRISE  the dedicated one -> .dev.vars.hyperdrive.enterprise
// The host you expect goes in EXPECTED_DB_HOST[_<BINDING>]; the script stops before connecting if it differs.
import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { checkTarget, SHARED } from "./targets.ts";

const args = process.argv.slice(2);
const flagged = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const target = flagged("--target") ?? SHARED;
// shortcut: one dedicated database per file; give each extra enterprise binding its own file name when there is a second.
const file = flagged("--file") ?? (target === SHARED ? ".dev.vars.hyperdrive" : ".dev.vars.hyperdrive.enterprise");
// Only names that .gitignore covers.
if (!/^\.dev\.vars\.hyperdrive(\.enterprise)?(\.prod)?$/.test(file)) throw new Error("Write to a .dev.vars.hyperdrive[.enterprise][.prod] file.");
const checked = checkTarget(process.env, target);
const owner = checked.url;
const url = new URL(owner);

// base64url has no quote or URL-special character. ALTER ROLE takes no parameters.
const password = randomBytes(32).toString("base64url");
url.username = "stockroom_connector";
url.password = password;

async function run(connectionString: string, sql: string) {
  const db = new Client({ connectionString });
  try {
    await db.connect();
    return (await db.query(sql)).rows;
  } catch (error) {
    // The message or the error object could repeat the statement, password included.
    throw new Error(`Database step failed (${(error as { code?: string }).code ?? "no code"}).`);
  } finally {
    await db.end();
  }
}

console.log(`Setting the connector password on endpoint ${url.hostname.split(".")[0]}`);
await run(owner, `alter role stockroom_connector login password '${password}'`);
const path = join(import.meta.dirname, "..", file);
const binding = target === SHARED ? "HYPERDRIVE" : target;
writeFileSync(path, `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}=${JSON.stringify(url.href)}\n`, { mode: 0o600 });
chmodSync(path, 0o600); // "mode" applies only to a new file

const [role] = await run(url.href, "select current_user as name, rolbypassrls from pg_roles where rolname = current_user");
if (role.name !== "stockroom_connector" || role.rolbypassrls) throw new Error("The saved string does not log in as a restricted connector.");
console.log(`Saved ${file}. Checked: it logs in as stockroom_connector, without BYPASSRLS.`);
