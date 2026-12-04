// Copies the demo company's sample data into your own company, once.
import { Client } from "pg";

const orgId = process.argv[2] ?? "";
// Company IDs come from crypto.randomUUID() (src/auth-options.ts). Nothing else passes, "demo" included.
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orgId)) {
  throw new Error("Usage: npm run db:seed -- <company id>, as listed in the organization table.");
}
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error("Set MIGRATION_DATABASE_URL in .dev.vars.migrate.");

// In foreign key order. Every column except org_id, which is replaced.
const TABLES = [
  ["public.customers", "customer_id, name, email, city"],
  ["public.categories", "category_id, name"],
  ["public.products", "product_id, category_id, name, price"],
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
  for (const [table] of TABLES) {
    const { rowCount } = await db.query(`select 1 from ${table} where org_id = $1 limit 1`, [orgId]);
    if (rowCount) throw new Error(`Company ${orgId} already has rows in ${table}. Nothing was changed.`);
  }
  for (const [table, columns] of TABLES) {
    const { rowCount } = await db.query(
      `insert into ${table} (org_id, ${columns}) select $1, ${columns} from ${table} where org_id = 'demo'`,
      [orgId],
    );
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
