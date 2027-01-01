// The data matrix: company A against every table and every tool. The Worker runs as the connector here.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUESTIONS } from "../../src/questions";
import { A, B, bindings, call, connect, twoCompanies } from "./setup";

const TABLES = [
  "public.categories", "public.company_playbook", "public.company_settings", "public.customers", "public.import_rows", "public.imports", "public.order_items", "public.orders", "public.policy_documents", "public.policy_passages", "public.products",
  "staging.flat_sales", "staging.lines_2nf", "staging.orders_2nf", "staging.sales_1nf",
];
// Schemas a person added, as opposed to Postgres's own.
const OURS = "n.nspname not like 'pg\\_%' and n.nspname <> 'information_schema'";

let tokenA: string;
let owner: Client;
let connector: Client;
const theirRow = new Map<string, object>();

beforeAll(async () => {
  ({ tokenA } = await twoCompanies(async () => {}));
  owner = await connect(bindings.OWNER_URL);
  connector = await connect(env.HYPERDRIVE.connectionString);
  for (const table of TABLES) {
    const { rows } = await owner.query(`select * from ${table} limit 1`);
    // A new key, so only row-level security or a missing right can refuse it.
    if (rows[0]) theirRow.set(table, { ...rows[0], org_id: B, ...(table === "public.orders" ? { order_id: 999999 } : {}), ...(table === "public.order_items" ? { order_id: 1, line_no: 999 } : {}) });
  }
}, 180_000);
afterAll(async () => {
  await owner?.end();
  await connector?.end();
});

/** One statement as the connector, in a rolled-back transaction. A refusal comes back as its error code. */
async function attempt(company: string | null, sql: string, params: unknown[] = []) {
  await connector.query("begin");
  try {
    if (company) await connector.query("select set_config('app.tenant_id', $1, true)", [company]);
    const { rows, rowCount } = await connector.query(sql, params);
    return { rows, rowCount, code: undefined };
  } catch (error) {
    return { rows: [], rowCount: 0, code: (error as { code?: string }).code };
  } finally {
    await connector.query("rollback");
  }
}
const REFUSED = "42501"; // no privilege, or a row-level security violation

it.each(["public.policy_documents", "public.policy_passages"])("the connector may select, insert and delete on %s, and not update", async (table) => {
  const { rows } = await owner.query(
    `select has_table_privilege('stockroom_connector', $1, 'SELECT') as s, has_table_privilege('stockroom_connector', $1, 'INSERT') as i,
       has_table_privilege('stockroom_connector', $1, 'DELETE') as d, has_any_column_privilege('stockroom_connector', $1, 'UPDATE') as u`,
    [table],
  );
  expect(rows[0]).toEqual({ s: true, i: true, d: true, u: false });
});

it("covers every table there is", async () => {
  const { rows } = await owner.query(
    `select n.nspname || '.' || c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p') and ${OURS} order by 1`,
  );
  expect(rows.map((r) => r.t)).toEqual(TABLES);
});

describe.each(TABLES)("company A against %s", (table) => {
  it("reads no row of company B", async () => {
    const { rows, code } = await attempt(A, `select count(*)::int as n from ${table} where org_id = $1`, [B]);
    if (code) expect(code).toBe(REFUSED);
    else expect(rows[0].n).toBe(0);
  });

  it("writes no row for company B", async () => {
    const row = theirRow.get(table) ?? { org_id: B };
    expect((await attempt(A, `insert into ${table} select * from json_populate_record(null::${table}, $1)`, [row])).code).toBe(REFUSED);
  });

  it("changes and deletes nothing of company B's", async () => {
    for (const sql of [`update ${table} set org_id = org_id where org_id = $1`, `delete from ${table} where org_id = $1`]) {
      const { rowCount, code } = await attempt(A, sql, [B]);
      if (code) expect(code, sql).toBe(REFUSED);
      else expect(rowCount, sql).toBe(0);
    }
    expect((await attempt(A, `truncate ${table} cascade`)).code).toBe(REFUSED);
  });

  it("shows nothing when no company is set", async () => {
    const { rows, code } = await attempt(null, `select count(*)::int as n from ${table}`);
    if (code) expect(code).toBe(REFUSED);
    else expect(rows[0].n).toBe(0);
  });

  it("has row-level security enabled and forced, and no TRUNCATE for either role", async () => {
    const { rows } = await owner.query(
      `select relrowsecurity, relforcerowsecurity,
         has_table_privilege(current_user, oid, 'TRUNCATE') as owner_truncate,
         has_table_privilege('stockroom_connector', oid, 'TRUNCATE') as connector_truncate
       from pg_class where oid = $1::regclass`,
      [table],
    );
    expect(rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true, owner_truncate: false, connector_truncate: false });
  });
});

describe("the tools return company A's real data and nothing of B's", () => {
  const calls: [string, object, string][] = [
    ["describe_schema", {}, "tables"],
    ...Object.keys(QUESTIONS).map((question): [string, object, string] => ["answer_business_question", { question }, "rows"]),
    ["compare_designs", { question: "revenue_by_city" }, "differences"],
    ["list_orders", {}, "orders"],
    ["search_sales_policy", { question: "can unopened items be returned" }, "passages"],
    ["find_products", { description: "rice" }, "products"],
    ["get_sales_summary", { group_by: "month" }, "rows"],
    ["get_sales_summary", { group_by: "product" }, "rows"],
    ["get_sales_summary", { group_by: "customer" }, "rows"],
  ];
  it.each(calls)("%s %j", async (tool, args, list) => {
    const result = await call(tokenA, tool, args);
    expect(result[list].length).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toContain("LEAK");
  });

  it("create_order writes for company A only", async () => {
    const { customer_email, items } = (await call(tokenA, "list_orders", { limit: 1 })).orders[0];
    const { order } = await call(tokenA, "create_order", { customer_email, items: [{ product_name: items[0].product, quantity: 1 }] });
    const { rows } = await owner.query("select org_id from public.orders where order_id = $1 and order_date = $2", [order.order_id, order.order_date]);
    expect(rows).toEqual([{ org_id: A }]);
  });
});

describe("the connector role", () => {
  it("is who the Worker would be, and cannot skip a policy", async () => {
    const { rows } = await connector.query("select current_user as u, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb from pg_roles where rolname = current_user");
    expect(rows[0]).toEqual({ u: "stockroom_connector", rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });
    expect((await owner.query("select 1 from pg_auth_members where member = 'stockroom_connector'::regrole")).rows).toEqual([]);
  });

  it("cannot change the schema", async () => {
    for (const sql of ["create table public.x (i int)", "alter table public.orders disable row level security", "drop table public.orders"]) {
      expect((await attempt(A, sql)).code, sql).toBe(REFUSED);
    }
  });

  it("reaches no SECURITY DEFINER function, materialized view or view that skips security_invoker", async () => {
    const functions = await owner.query(
      `select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.prosecdef and ${OURS} and has_schema_privilege('stockroom_connector', n.oid, 'USAGE')
         and has_function_privilege('stockroom_connector', p.oid, 'EXECUTE')`,
    );
    const views = await owner.query(
      `select c.oid::regclass::text as v from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('v', 'm') and ${OURS} and has_schema_privilege('stockroom_connector', n.oid, 'USAGE')
         and has_table_privilege('stockroom_connector', c.oid, 'SELECT')
         and (c.relkind = 'm' or not coalesce(c.reloptions && array['security_invoker=true', 'security_invoker=on', 'security_invoker=1'], false))`,
    );
    expect([...functions.rows, ...views.rows]).toEqual([]);
  });
});
