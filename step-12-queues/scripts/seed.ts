// Copies the demo company's sample data into your own company, once.
import { Client } from "pg";
import { checkTarget, parseTargetArgs } from "./targets.ts";

// npm run db:seed -- <company id> [--target HYPERDRIVE_ENTERPRISE]. The host you expect goes in EXPECTED_DB_HOST[_<BINDING>].
const { target, rest } = parseTargetArgs(process.argv.slice(2));
const orgId = rest[0] ?? "";
// Company IDs come from crypto.randomUUID() (src/auth-options.ts). Nothing else passes, "demo" included.
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orgId)) {
  throw new Error("Usage: npm run db:seed -- <company id> [--target HYPERDRIVE_ENTERPRISE], as listed in the organization table.");
}
// Stops here, before any connection, unless the host is exactly the one you said to expect.
const { url } = checkTarget(process.env, target);

// In foreign key order. Every column except org_id, which is replaced.
const TABLES = [
  ["public.customers", "customer_id, name, email, city"],
  ["public.categories", "category_id, name"],
  ["public.products", "product_id, category_id, name, price, description"],
  ["public.orders", "order_id, customer_id, order_date"],
  ["public.order_items", "order_id, line_no, product_id, quantity, unit_price"],
  ["staging.flat_sales", "order_no, line_no, order_date, customer_name, customer_email, customer_city, product_name, category, price, quantity"],
];

const { host, pathname } = new URL(url);
console.log(`Seeding ${host}${pathname}`);
const db = new Client({ connectionString: url });
await db.connect();
try {
  await db.query("begin");
  // Two runs at once would both see an empty company.
  await db.query("select pg_advisory_xact_lock(hashtext('seed'))");
  // Row-level security shows one company at a time, so read the demo rows first, then switch.
  const actAs = (company: string) => db.query("select set_config('app.tenant_id', $1, true)", [company]);
  await actAs(orgId);
  for (const [table] of TABLES) {
    const { rowCount } = await db.query(`select 1 from ${table} where org_id = $1 limit 1`, [orgId]);
    if (rowCount) throw new Error(`Company ${orgId} already has rows in ${table}. Nothing was changed.`);
  }
  await actAs("demo");
  for (const [i, [table, columns]] of TABLES.entries()) {
    await db.query(`create temp table seed_${i} on commit drop as select ${columns} from ${table} where org_id = 'demo'`);
  }
  await actAs(orgId);
  for (const [i, [table, columns]] of TABLES.entries()) {
    const { rowCount } = await db.query(`insert into ${table} (org_id, ${columns}) select $1, ${columns} from seed_${i}`, [orgId]);
    if (!rowCount) throw new Error(`The demo company has no rows in ${table}. Run npm run db:migrate first.`);
    console.log(`${table}: ${rowCount}`);
  }
  await db.query("commit");
  console.log("Done.");
} catch (error) {
  await db.query("rollback");
  throw error;
} finally {
  await db.end();
}
