/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { embed } from "../src/embed";
import { checkVectors, embedTexts, TEST_MODEL, testVector } from "../src/embedding";
import { splitRules } from "../src/passages";

const dot = (a: number[], b: number[]) => a.reduce((sum, n, i) => sum + n * b[i], 0);
const policies = import.meta.glob("../policies/*/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("the test embedder", () => {
  it("is what the Worker uses under test, with no network", async () => {
    const { model, vectors } = await embed(["returns"]);
    expect(model).toBe(TEST_MODEL);
    expect(vectors[0]).toHaveLength(1024);
  });
  it("repeats itself, and puts texts that share words closer", () => {
    expect(testVector("discount limit")).toEqual(testVector("discount limit"));
    const question = testVector("can I give a discount to a new customer");
    expect(dot(question, testVector("A new customer gets no discount."))).toBeGreaterThan(dot(question, testVector("Invoices are due in 15 days.")));
    expect(testVector("")).toHaveLength(1024);
  });
});

describe("checking the model's answer", () => {
  const vector = new Array(1024).fill(0.1);
  it("passes 1,024 numbers and fails loudly otherwise", async () => {
    expect(checkVectors({ data: [vector] }, 1)).toEqual([vector]);
    for (const bad of [null, {}, { data: [] }, { data: [vector.slice(1)] }, { data: [vector.with(0, NaN)] }]) {
      expect(() => checkVectors(bad, 1), JSON.stringify(bad)?.slice(0, 40)).toThrow();
    }
    await expect(embedTexts(["a"], async () => ({ data: [[1, 2, 3]] }), false)).rejects.toThrow("not 1024 numbers");
  });
});

describe("the sample policies", () => {
  it("cites the line each rule is on", () => {
    expect(splitRules("# Title\r\n\r\n1. First rule.\r\n## Part two\r\n2. Second rule.\r\n")).toEqual([{ line: 3, content: "First rule." }, { line: 5, content: "Second rule." }]);
    expect(() => splitRules("# No rules")).toThrow();
    expect(() => splitRules("1. A rule that\nwraps.")).toThrow("Line 2 is not a numbered rule");
  });
  it("gives both companies discounts, returns and credit terms, with a lower discount limit at one", () => {
    expect(Object.keys(policies)).toHaveLength(6);
    for (const text of Object.values(policies)) expect(splitRules(text).length).toBeGreaterThanOrEqual(4);
    expect(policies["../policies/cedar/discounts.md"]).toContain("more than 10%");
    expect(policies["../policies/brightline/discounts.md"]).toContain("more than 20%");
  });
});
