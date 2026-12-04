import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withDb } from "./db";
import { COMPARISONS, comparisonSql, QUESTIONS, SCHEMA_SQL } from "./questions";
import { toolError, untrusted } from "./replies";

const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const names = <T extends object>(record: T) => Object.keys(record) as [keyof T & string, ...(keyof T & string)[]];

// The cause goes to the log only: a database message can name rows and hosts.
function databaseError(tool: string, error: unknown) {
  console.error(`${tool} failed:`, error instanceof Error ? error.message : error);
  return toolError("The sales database could not be read. Wait a moment, then try again.");
}

/** orgId comes from the verified token. No tool here takes a company, a user or SQL as input. */
export function registerSalesTools(server: McpServer, orgId: string) {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales schema",
      description:
        "Show the sales tables, their columns and their primary, foreign and unique keys. Use when asked how the data is organised, how tables relate, or why the design is split this way. Returns structure only, never sales data: for figures use answer_business_question.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(z.object({ table: z.string(), columns: z.array(z.string()), keys: z.array(z.string()) })),
        notes: z.array(z.string()),
      }),
      annotations,
    },
    async () => {
      try {
        const { rows } = await withDb((db) => db.query(SCHEMA_SQL));
        const result = {
          tables: rows,
          notes: [
            "public.* is the normalized (3NF) design. staging.flat_sales is the original spreadsheet, kept for comparison.",
            "order_items.unit_price is a deliberate copy: the price at the time of sale. products.price is the current price.",
          ],
        };
        return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        return databaseError("describe_schema", error);
      }
    },
  );

  const questionList = Object.entries(QUESTIONS).map(([name, { asks }]) => `${name}: ${asks}`).join(" ");
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description: `Answer one of ten fixed questions about your company's sales, in PKR. Use for revenue, orders, products, categories, customers and cities. ${questionList} Takes no date range or filter and cannot answer anything outside this list: say so rather than guessing. Not for table structure (describe_schema) or for spreadsheet problems (compare_designs).`,
      inputSchema: z.object({ question: z.enum(names(QUESTIONS)).describe("Which of the listed questions to run.") }),
      outputSchema: z.object({
        question: z.string(),
        rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))),
        // True when the row cap was reached, so older or smaller rows may be missing.
        capped: z.boolean(),
      }),
      annotations,
    },
    async ({ question }) => {
      try {
        const { rows } = await withDb((db) => db.query(QUESTIONS[question].sql, [orgId]));
        const result = { question, rows, capped: rows.length === 50 };
        const summary = rows.length
          ? `${QUESTIONS[question].asks} ${rows.length} row(s).`
          : "No sales data has been loaded for your company.";
        return { content: [{ type: "text", text: untrusted(summary, result, "names") }], structuredContent: result };
      } catch (error) {
        return databaseError("answer_business_question", error);
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare spreadsheet and normalized design",
      description:
        "Run one revenue question against both the original spreadsheet and the normalized tables, and report where they differ and why: customers with conflicting details (such as two cities) and cells holding several products. Use when asked why the old spreadsheet disagrees, or why normalization matters. Not for ordinary sales figures: answer_business_question gives the correct ones.",
      inputSchema: z.object({
        question: z.enum(names(COMPARISONS)).describe("revenue_by_city shows a customer listed under two cities. revenue_by_product and revenue_by_customer show what multi-product cells lose."),
      }),
      outputSchema: z.object({
        question: z.string(),
        flat_rows: z.number(),
        flat_total_pkr: z.number(),
        normalized_total_pkr: z.number(),
        differences: z.array(z.object({ label: z.string(), flat_pkr: z.number().nullable(), normalized_pkr: z.number().nullable() })),
        customers_with_conflicting_details: z.array(z.object({ email: z.string(), names: z.array(z.string()), cities: z.array(z.string()) })),
        rows_with_lists_in_a_cell: z.array(z.object({ order_no: z.number(), products: z.string() })),
      }),
      annotations,
    },
    async ({ question }) => {
      try {
        const { rows } = await withDb((db) => db.query(comparisonSql(question), [orgId]));
        const result = { question, ...rows[0] };
        const summary = result.flat_rows
          ? "The spreadsheet figures leave out rows with a list in a cell, which it cannot total. The normalized tables use each customer's latest details."
          : "No spreadsheet rows have been loaded for your company.";
        return { content: [{ type: "text", text: untrusted(summary, result, "names and products") }], structuredContent: result };
      } catch (error) {
        return databaseError("compare_designs", error);
      }
    },
  );
}
