// Runs the real migration and seed scripts against the Neon test branch, which it wipes.
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { CONNECT_ATTEMPT_MS, testDatabaseUrl } from "./guard";

const url = testDatabaseUrl();
const db = new Client({ connectionString: url });
const dir = mkdtempSync(join(tmpdir(), "migrations-"));
const wipe = () => db.query("drop schema if exists staging cascade; drop schema public cascade; create schema public");

beforeAll(async () => {
  await db.connect();
  await wipe();
});
afterAll(async () => {
  await wipe();
  await db.end();
  rmSync(dir, { recursive: true });
});

const migration = (name: string, sql: string) => writeFileSync(join(dir, name), sql);
const script = (name: string, args: string[] = [], env: Record<string, string> = {}) =>
  promisify(execFile)(process.execPath, [`--network-family-autoselection-attempt-timeout=${CONNECT_ATTEMPT_MS}`, join(import.meta.dirname, "../../scripts", name), ...args], {
    // The scripts now require the host you expect. The guard already refused any blocked host for this URL.
    env: { ...process.env, MIGRATION_DATABASE_URL: url, EXPECTED_DB_HOST: new URL(url).hostname.split(".")[0], ...env },
  });
const migrate = () => script("migrate.ts", [], { MIGRATIONS_DIR: dir });
const applied = async () => (await db.query("select name from schema_migrations order by name")).rows.map((row) => row.name);
const exists = async (table: string) => (await db.query("select to_regclass($1) as found", [table])).rows[0].found !== null;

it("applies in order, once, and rolls a failure back", async () => {
  migration("0002_child.sql", "create table child (id int primary key, parent_id int not null references parent)");
  migration("0001_parent.sql", "create table parent (id int primary key)");
  expect((await migrate()).stdout).toContain("applied 0002_child.sql");
  expect(await applied()).toEqual(["0001_parent.sql", "0002_child.sql"]);
  expect((await migrate()).stdout).toContain("Nothing to apply.");

  migration("0003_broken.sql", "create table half (id int); select no_such_column");
  await expect(migrate()).rejects.toThrow("0003_broken.sql failed and was rolled back");
  expect(await exists("half")).toBe(false);
  expect(await applied()).toHaveLength(2);
});

it("refuses an edited or missing applied file", async () => {
  rmSync(join(dir, "0003_broken.sql"));
  migration("0001_parent.sql", "create table parent (id bigint primary key)");
  await expect(migrate()).rejects.toThrow("changed after it was applied");
  rmSync(join(dir, "0001_parent.sql"));
  await expect(migrate()).rejects.toThrow("its file is gone");
});

it("builds the real schema and seeds a company exactly once", async () => {
  await wipe();
  await script("migrate.ts");
  const company = "00000000-0000-4000-8000-000000000001";
  for (const bad of ["demo", "", `${company} `, `${company}'; drop table orders; --`, company.replace("-", ""), "ABCDEF00-0000-4000-8000-000000000001"]) {
    await expect(script("seed.ts", [bad]), bad).rejects.toThrow("Usage:");
  }

  await script("seed.ts", [company]);
  await expect(script("seed.ts", [company])).rejects.toThrow("already has rows");

  const revenue = async (org: string) =>
    (await db.query("select count(*) as lines, sum(quantity * unit_price) as total from order_items where org_id = $1", [org])).rows[0];
  expect(await revenue(company)).toEqual({ lines: "308", total: "1819380" });
  expect(await revenue("demo")).toEqual({ lines: "308", total: "1819380" });
});
