// Every tool as company A, with company B's data present. It runs twice: with the Worker as the
// connector (row-level security on) and as the owner (bypasses it), which checks the queries themselves.
import { beforeAll, describe, expect, it } from "vitest";
import { COMPARISONS, QUESTIONS } from "../../src/questions";
import { A, B, bindings, call, connect, rawCall, twoCompanies } from "./setup";

let tokenA: string;
let tokenB: string;

const CALLS: [string, object][] = [
  ["describe_schema", {}],
  ...Object.keys(QUESTIONS).map((question): [string, object] => ["answer_business_question", { question }]),
  ...Object.keys(COMPARISONS).map((question): [string, object] => ["compare_designs", { question }]),
  ["list_orders", {}],
  ["list_orders", { customer: "a", product: "a", from: "2026-01-01", to: "2026-10-31", limit: 5 }],
  ["get_sales_summary", { group_by: "month" }],
  ["get_sales_summary", { group_by: "product" }],
  ["get_sales_summary", { group_by: "customer", from: "2026-01-01" }],
];
const label = ([name, args]: [string, object]) => `${name} ${JSON.stringify(args)}`;
const alone = new Map<string, unknown>();

beforeAll(async () => {
  ({ tokenA, tokenB } = await twoCompanies(async (token) => {
    for (const one of CALLS) alone.set(label(one), await call(token, ...one));
  }));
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
  // A company named in the arguments is refused outright, and the refusal shows nothing of that company.
  const sneaky = await rawCall(tokenA, "answer_business_question", { question: "best_customers", orgId: B, org_id: B });
  expect(sneaky.isError).toBe(true);
  expect(sneaky.content[0].text).toContain("Unrecognized keys");
  expect(JSON.stringify(sneaky)).not.toContain("LEAK");
  const theirs = await rawCall(tokenB, "answer_business_question", { question: "best_customers", orgId: A });
  expect(theirs.isError).toBe(true);
  expect(theirs.content[0].text).toContain("Unrecognized key");
  // Without the stray arguments each token still gets its own company, and only that one.
  expect(JSON.stringify(await call(tokenA, "answer_business_question", { question: "best_customers" }))).not.toContain("LEAK");
  expect((await call(tokenB, "answer_business_question", { question: "best_customers" })).rows[0].customer).toContain("LEAK");
});

it("describes keys and holds no data", async () => {
  const { tables } = await call(tokenA, "describe_schema", {});
  expect(tables.map((t: { table: string }) => t.table)).toEqual([
    "public.categories", "public.customers", "public.order_items", "public.orders", "public.products", "staging.flat_sales",
  ]);
  expect(JSON.stringify(tables)).toContain("FOREIGN KEY (org_id, customer_id)");
  expect(JSON.stringify(tables)).not.toMatch(/Karachi|example\.com/);
});

it("pages through every order once, newest first", async () => {
  const seen: number[] = [];
  let cursor: string | undefined;
  do {
    const page = await call(tokenA, "list_orders", { limit: 50, cursor });
    seen.push(...page.orders.map((o: { order_id: number }) => o.order_id));
    cursor = page.nextCursor;
  } while (cursor);
  expect(seen).toHaveLength(154);
  expect(new Set(seen).size).toBe(154);
  for (const bad of ["nonsense!", btoa("2026-01-01|1|2"), btoa("2026-13-01|1")]) {
    expect((await rawCall(tokenA, "list_orders", { cursor: bad })).content[0].text, bad).toContain("cursor is not valid");
  }
});

it("totals the same money however it is grouped", async () => {
  for (const group_by of ["month", "product", "customer"]) {
    const result = await call(tokenA, "get_sales_summary", { group_by });
    expect(result.total_pkr, group_by).toBe(1819380);
    expect(result.rows.length, group_by).toBeGreaterThan(0);
  }
});

// Last, because these add orders.
describe("create_order", () => {
  const count = async () => {
    const db = await connect(bindings.OWNER_URL);
    try {
      return (await db.query("select (select count(*)::int from public.orders) as orders, (select count(*)::int from public.order_items) as lines")).rows[0];
    } finally {
      await db.end();
    }
  };
  const first = async () => (await call(tokenA, "list_orders", { limit: 1 })).orders[0];

  it("writes the order with today's price, numbering concurrent orders apart", async () => {
    const { customer_email, items } = await first();
    const wanted = { customer_email, items: [{ product_name: items[0].product, quantity: 3 }] };
    const made = await Promise.all([1, 2, 3].map(() => call(tokenA, "create_order", wanted)));
    expect(made.map((m) => m.order.order_id).sort()).toEqual([155, 156, 157]);
    expect(made[0].order.total_pkr).toBe(3 * made[0].order.items[0].unit_price_pkr);
    expect(made[0].order.order_date).toBe(new Date().toISOString().slice(0, 10));
    expect(JSON.stringify(made)).not.toContain("LEAK");
  });

  it("says the same 'not found' for a missing row and another company's, and writes nothing", async () => {
    const { customer_email, items } = await first();
    const product_name = items[0].product;
    const before = await count();
    const refuse = async (args: object) => {
      const result = await rawCall(tokenA, "create_order", args);
      expect(result.isError).toBe(true);
      return result.content[0].text;
    };
    const customer = (email: string) => refuse({ customer_email: email, items: [{ product_name, quantity: 1 }] });
    expect(await customer("only-b@leak.example.com")).toBe(await customer("nobody@example.com"));
    const product = (name: string) => refuse({ customer_email, items: [{ product_name: name, quantity: 1 }] });
    const theirs = await product("LEAK product 1");
    expect(theirs).toBe(await product("No such product"));
    expect(theirs).not.toContain("LEAK");
    expect(await count()).toEqual(before);
  });

  it("leaves no header behind when a line fails", async () => {
    const { customer_email, items } = await first();
    const db = await connect(bindings.OWNER_URL);
    try {
      await db.query("alter table public.order_items add constraint planted_failure check (quantity <> 4242) not valid");
      const before = await count();
      const result = await rawCall(tokenA, "create_order", { customer_email, items: [{ product_name: items[0].product, quantity: 4242 }] });
      expect(result.content[0].text).toContain("could not be confirmed");
      expect(await count()).toEqual(before);
    } finally {
      await db.query("alter table public.order_items drop constraint if exists planted_failure");
      await db.end();
    }
  });
});
