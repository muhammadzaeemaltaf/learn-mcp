// Every tool and every named question as company A, with company B's data present.
import { env, exports } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { COMPARISONS, QUESTIONS } from "../../src/questions";
import { signedInMember } from "../token";

const A = "org-1";
const B = "org-2";
let tokenA: string;
let tokenB: string;

async function call(token: string, name: string, args: object) {
  const response = await exports.default.fetch("http://localhost:8787/mcp", {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const { result } = await response.json<{ result: { isError?: boolean; content: { text: string }[]; structuredContent?: any } }>(); // any: each tool has its own shape
  expect(result.isError, result.content[0].text).toBeFalsy();
  return result.structuredContent;
}

const CALLS: [string, object][] = [
  ["describe_schema", {}],
  ...Object.keys(QUESTIONS).map((question): [string, object] => ["answer_business_question", { question }]),
  ...Object.keys(COMPARISONS).map((question): [string, object] => ["compare_designs", { question }]),
];
const label = ([name, args]: [string, object]) => `${name} ${(args as { question?: string }).question ?? ""}`;
const alone = new Map<string, unknown>();

// Company B reuses every one of A's IDs, so a join that forgets org_id matches B's rows too.
// Its amounts are huge and its dates are both older and newer than A's.
const COMPANY_B = `
  insert into public.customers select '${B}', customer_id, 'LEAK customer ' || customer_id, email, 'LEAK city' from public.customers where org_id = '${A}';
  insert into public.categories select '${B}', category_id, 'LEAK category ' || category_id from public.categories where org_id = '${A}';
  insert into public.products select '${B}', product_id, category_id, 'LEAK product ' || product_id, price from public.products where org_id = '${A}';
  insert into public.orders select '${B}', order_id, customer_id, order_date + case when order_id % 2 = 0 then 900 else -900 end from public.orders where org_id = '${A}';
  insert into public.order_items select '${B}', order_id, line_no, product_id, quantity * 1000, unit_price from public.order_items where org_id = '${A}';
  insert into staging.flat_sales select '${B}', order_no, line_no, order_date, 'LEAK ' || customer_name, customer_email, 'LEAK ' || customer_city,
    'LEAK ' || product_name, category, price, quantity from staging.flat_sales where org_id = '${A}';`;

beforeAll(async () => {
  const people = await signedInMember();
  tokenA = await people.token();
  tokenB = await people.join("user-2", B);

  const db = new Client({ connectionString: env.DATABASE_URL });
  // pg's Workers socket reports its own closing as an error, which is unhandled without a listener.
  db.on("error", (error) => console.log("test connection:", error.message));
  await db.connect();
  try {
    await db.query("drop schema if exists staging cascade; drop schema public cascade; create schema public");
    for (const sql of (env as unknown as { SALES_SQL: string[] }).SALES_SQL) await db.query(sql);
    // Move the sample data to company A.
    for (const table of ["public.customers", "public.categories", "public.products", "public.orders", "public.order_items"]) {
      const columns = (await db.query(`select * from ${table} limit 0`)).fields.map((f) => f.name).slice(1).join(", ");
      await db.query(`insert into ${table} (org_id, ${columns}) select '${A}', ${columns} from ${table} where org_id = 'demo'`);
    }
    await db.query(`update staging.flat_sales set org_id = '${A}'`);
    for (const call_ of CALLS) alone.set(label(call_), await call(tokenA, ...call_));
    await db.query(COMPANY_B);
  } finally {
    await db.end();
  }
}, 180_000);

describe("company A, with company B present", () => {
  it.each(CALLS.map((c) => [label(c), c] as const))("%s is unchanged and shows nothing of B's", async (name, [tool, args]) => {
    const result = await call(tokenA, tool, args);
    expect(JSON.stringify(result)).not.toContain("LEAK");
    expect(result).toEqual(alone.get(name));
  });
});

it("returns real figures, so 'unchanged' means something", async () => {
  for (const question of Object.keys(QUESTIONS)) {
    expect((await call(tokenA, "answer_business_question", { question })).rows.length, question).toBeGreaterThan(0);
  }
  const city = await call(tokenA, "compare_designs", { question: "revenue_by_city" });
  expect(city.customers_with_conflicting_details).toEqual([
    { email: "info@multantraders.example.com", names: ["Multan Traders"], cities: ["Faisalabad", "Multan"] },
  ]);
  expect(city.rows_with_lists_in_a_cell).toHaveLength(3);
  expect(city.differences.map((d: { label: string }) => d.label)).toContain("Multan");
  expect(city.normalized_total_pkr).toBe(1819380);
});

it("takes the company from the token, whatever the arguments say", async () => {
  const sneaky = await call(tokenA, "answer_business_question", { question: "best_customers", orgId: B, org_id: B });
  expect(JSON.stringify(sneaky)).not.toContain("LEAK");
  const theirs = await call(tokenB, "answer_business_question", { question: "best_customers", orgId: A });
  expect(theirs.rows[0].customer).toContain("LEAK");
});

it("describes keys and holds no data", async () => {
  const { tables } = await call(tokenA, "describe_schema", {});
  expect(tables.map((t: { table: string }) => t.table)).toEqual([
    "public.categories", "public.customers", "public.order_items", "public.orders", "public.products", "staging.flat_sales",
  ]);
  expect(JSON.stringify(tables)).toContain("FOREIGN KEY (org_id, customer_id)");
  expect(JSON.stringify(tables)).not.toMatch(/Karachi|example\.com/);
});
