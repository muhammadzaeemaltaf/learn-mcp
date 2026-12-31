// Applies db/migrations/NNNN_name.sql in order, each once, and records it in schema_migrations.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error("Set MIGRATION_DATABASE_URL in .dev.vars.migrate (the direct string, no -pooler).");
const { host, pathname } = new URL(url);
// The advisory lock below belongs to one session, which a pooler does not keep.
if (host.includes("-pooler")) throw new Error("Use the direct connection string, not the -pooler one.");

// The override is for the tests, which bring their own files.
const dir = process.env.MIGRATIONS_DIR ?? join(import.meta.dirname, "../db/migrations");
const files = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
const bad = files.find((name) => !/^\d{4}_[a-z0-9_]+\.sql$/.test(name));
if (bad) throw new Error(`Name migrations like 0001_flat_sales.sql, not ${bad}.`);
if (new Set(files.map((name) => name.slice(0, 4))).size !== files.length) throw new Error("Two migrations share a number.");

// Shows which branch is about to change, without printing the password.
console.log(`Migrating ${host}${pathname}`);
// Set EXPECTED_DB_HOST to stop before connecting if the branch is not the one you meant.
if (process.env.EXPECTED_DB_HOST && !host.startsWith(`${process.env.EXPECTED_DB_HOST}.`)) throw new Error(`Expected ${process.env.EXPECTED_DB_HOST}, refusing.`);
const db = new Client({ connectionString: url });
await db.connect();
try {
  await db.query("select pg_advisory_lock(hashtext('schema_migrations'))");
  await db.query(
    `create table if not exists public.schema_migrations (
       name text primary key,
       checksum text not null,
       applied_at timestamptz not null default now()
     )`,
  );
  const { rows } = await db.query<{ name: string; checksum: string }>("select name, checksum from public.schema_migrations");
  const applied = new Map(rows.map((row) => [row.name, row.checksum]));
  const missing = rows.find((row) => !files.includes(row.name));
  if (missing) throw new Error(`${missing.name} was applied but its file is gone.`);

  // Check every file before changing anything.
  const pending: { name: string; sql: string; checksum: string }[] = [];
  for (const name of files) {
    const sql = readFileSync(join(dir, name), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    if (!applied.has(name)) pending.push({ name, sql, checksum });
    else if (applied.get(name) !== checksum) throw new Error(`${name} changed after it was applied. Add a new migration instead.`);
    else if (pending.length) throw new Error(`${pending[0].name} is numbered before ${name}, which already ran. Renumber it.`);
  }

  for (const { name, sql, checksum } of pending) {
    // shortcut: a file must not contain BEGIN, COMMIT or CREATE INDEX CONCURRENTLY; add an opt-out if one needs them.
    await db.query("begin");
    try {
      await db.query(sql);
      await db.query("insert into public.schema_migrations (name, checksum) values ($1, $2)", [name, checksum]);
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw new Error(`${name} failed and was rolled back.`, { cause: error });
    }
    console.log(`applied ${name}`);
  }
  console.log(pending.length ? "Done." : "Nothing to apply.");
} finally {
  await db.end();
}
