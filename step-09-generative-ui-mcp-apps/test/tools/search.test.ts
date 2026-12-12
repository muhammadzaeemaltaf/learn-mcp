// Search by meaning on the Neon test branch, with the test embedder. Both companies hold near-identical text,
// so only the company filter keeps them apart. It also runs as the owner role, which skips row-level security.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "pg";
import { A, bindings, call, connect, rawCall, twoCompanies } from "./setup";

let tokenA: string;
let tokenB: string;
let owner: Client;

beforeAll(async () => {
  ({ tokenA, tokenB } = await twoCompanies(async () => {}));
  owner = await connect(bindings.OWNER_URL);
}, 180_000);
afterAll(async () => {
  await owner?.end();
});

const search = (token: string, question: string) => call(token, "search_sales_policy", { question });

describe("one company's search never returns another company's passage", () => {
  it("even when asked with the other company's exact words", async () => {
    const result = await search(tokenA, "LEAK unopened items may be returned within seven days");
    expect(result.passages).toEqual([expect.objectContaining({ document: "returns", line: 1 })]);
    expect(result.abstained).toBe(false);
    expect(JSON.stringify(result)).not.toContain("LEAK");
    expect(JSON.stringify(await search(tokenB, "unopened items may be returned"))).toContain("LEAK rule");
  });
  it("and finds only its own products", async () => {
    const { products } = await call(tokenA, "find_products", { description: "rice", limit: 10 });
    expect(products.length).toBeGreaterThan(0);
    expect(JSON.stringify(products)).not.toContain("LEAK");
  });
});

describe("abstaining", () => {
  it("returns no passage for a question the policies do not cover", async () => {
    const result = await search(tokenA, "what is the weather in Paris");
    expect(result).toMatchObject({ passages: [], abstained: true });
    expect(result.message).toContain("do not cover");
  });
  it("says nothing is loaded when the company has no passages", async () => {
    await owner.query("delete from public.policy_documents where org_id = $1", [A]);
    const result = await search(tokenA, "can unopened items be returned");
    expect(result).toMatchObject({ passages: [], abstained: true });
    expect(result.message).toContain("No policy documents are loaded");
  });
  it("refuses a company given as input", async () => {
    const reply = await rawCall(tokenA, "search_sales_policy", { question: "returns", org_id: "org-2" });
    expect(reply.content[0].text).toContain("Unrecognized key");
  });
});

describe("add_policy_document", () => {
  const add = (token: string, text: string, name = "returns") => rawCall(token, "add_policy_document", { name, text });
  const rules = async () => (await owner.query("select org_id = $1 as mine, content from public.policy_passages order by 1, line", [A])).rows;

  it("replaces the whole earlier version, and only this company's", async () => {
    await add(tokenA, "1. Old first rule.\n2. Old second rule.");
    const reply = await add(tokenA, "# Returns\n\n1. Chilled goods cannot be returned.");
    expect(reply.structuredContent).toEqual({ document: "returns", passages: 1, replaced: true });
    expect(await rules()).toEqual([
      { mine: false, content: expect.stringContaining("LEAK rule") },
      { mine: true, content: "Chilled goods cannot be returned." },
    ]);
    const found = await search(tokenA, "can chilled goods be returned");
    expect(found.passages[0]).toMatchObject({ document: "returns", line: 3 });
  });

  it("refuses a member, a document too large and a line that is not a rule, and changes nothing", async () => {
    const before = await rules();
    const refused: [string, string, string][] = [
      [tokenB, "1. Anything.", "403 Forbidden"],
      [tokenA, `1. ${"x".repeat(20_001)}`, "too large"],
      [tokenA, Array.from({ length: 101 }, (_, i) => `${i + 1}. Rule.`).join("\n"), "too large"],
      [tokenA, "1. A rule that\nwraps.", "Line 2 is not a numbered rule"],
    ];
    for (const [token, text, why] of refused) {
      const reply = await add(token, text);
      expect(reply.isError, why).toBe(true);
      expect(reply.content[0].text).toContain(why);
    }
    expect(await rules()).toEqual(before);
  });
});
