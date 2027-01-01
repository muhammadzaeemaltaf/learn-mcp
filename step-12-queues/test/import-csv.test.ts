import { describe, expect, it } from "vitest";
import { MAX_ROWS, parseImport } from "../src/import-csv";

const head = "customer_email,product_name,quantity";

describe("parseImport", () => {
  it("reads quotes, commas, CRLF, a BOM and blank lines", () => {
    expect(parseImport(`\uFEFF${head}\r\na@x.com,"Tea, ""gold""",3\r\n\r\n`)).toEqual({ rows: [{ rowNo: 1, customer_email: "a@x.com", product_name: 'Tea, "gold"', quantity: "3" }] });
  });
  it.each([
    ["a wrong header", "email,product,qty\na,b,1"],
    ["no rows", head],
    ["an unquoted comma", `${head}\na@x.com,Tea, gold,3`],
    ["an open quote", `${head}\na@x.com,"Tea,3`],
    ["too many rows", [head, ...Array(MAX_ROWS + 1).fill("a@x.com,Tea,1")].join("\n")],
    ["too many bytes", `${head}\na@x.com,${"é".repeat(60_000)},1`],
  ])("refuses %s", (_, csv) => {
    expect(parseImport(csv)).toHaveProperty("problem");
  });
});
