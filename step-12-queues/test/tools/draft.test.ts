// The draft tools against the test branch: submit_draft writes through the same function as create_order.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindings, call, connect, rawCall, twoCompanies } from "./setup";

let tokenA: string;
let tokenB: string;
let owner: Client;
let customer_email: string;
let product_name: string;

beforeAll(async () => {
  ({ tokenA, tokenB } = await twoCompanies(async () => {}));
  owner = await connect(bindings.OWNER_URL);
  const first = (await call(tokenA, "list_orders", { limit: 1 })).orders[0];
  customer_email = first.customer_email;
  product_name = first.items[0].product;
}, 180_000);
afterAll(async () => {
  await owner?.end();
});

const orders = async () => (await owner.query("select count(*)::int as n from public.orders")).rows[0].n as number;
const set = (quantity: number, product = product_name) => call(tokenA, "add_to_draft", { customer_email, product_name: product, quantity });

describe("the draft tools", () => {
  it("keeps the total between calls, shows it to its owner only, and writes no order", async () => {
    const before = await orders();
    await set(30);
    expect((await set(40)).quantity).toBe(40);
    await set(40);
    expect((await call(tokenA, "view_draft", {})).draft.items).toEqual([{ product_name, quantity: 40 }]);
    expect((await call(tokenB, "view_draft", {})).draft).toBeNull();
    expect(await orders()).toBe(before);
  });

  it("saves one order for two simultaneous submits, then clears the draft", async () => {
    const before = await orders();
    const both = await Promise.all([rawCall(tokenA, "submit_draft", {}), rawCall(tokenA, "submit_draft", {})]);
    const saved = both.filter((r) => !r.isError);
    expect(saved).toHaveLength(1);
    expect(saved[0].structuredContent.order.items[0].quantity).toBe(40);
    expect(await orders()).toBe(before + 1);
    expect((await call(tokenA, "view_draft", {})).draft).toBeNull();
  });

  it("keeps the draft open when the order is refused", async () => {
    await set(1, "No such product");
    const before = await orders();
    const result = await rawCall(tokenA, "submit_draft", {});
    expect(result.content[0].text).toContain("Your draft is unchanged");
    expect(await orders()).toBe(before);
    expect((await call(tokenA, "view_draft", {})).draft.status).toBe("open");
    expect((await call(tokenA, "clear_draft", {})).cleared).toBe(true);
  });
});
