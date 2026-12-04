// Gives stockroom_connector a new password on the branch in .dev.vars.migrate, and saves that
// role's connection string to a git-ignored file. Prints no password and no connection string.
import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

const file = process.argv[2] ?? ".dev.vars.hyperdrive";
// Only names that .gitignore covers.
if (!/^\.dev\.vars\.hyperdrive(\.prod)?$/.test(file)) throw new Error("Write to .dev.vars.hyperdrive or .dev.vars.hyperdrive.prod.");
const owner = process.env.MIGRATION_DATABASE_URL;
if (!owner) throw new Error("Set MIGRATION_DATABASE_URL in .dev.vars.migrate (the direct string, no -pooler).");
const url = new URL(owner);
if (url.hostname.includes("-pooler")) throw new Error("Use the direct connection string, not the -pooler one.");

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
writeFileSync(path, `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=${JSON.stringify(url.href)}\n`, { mode: 0o600 });
chmodSync(path, 0o600); // "mode" applies only to a new file

const [role] = await run(url.href, "select current_user as name, rolbypassrls from pg_roles where rolname = current_user");
if (role.name !== "stockroom_connector" || role.rolbypassrls) throw new Error("The saved string does not log in as a restricted connector.");
console.log(`Saved ${file}. Checked: it logs in as stockroom_connector, without BYPASSRLS.`);
