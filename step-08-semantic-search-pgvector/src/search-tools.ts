// Search by meaning, and the documents it searches. No tool here takes a company: the company comes from ctx, which comes from the verified token.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import { embed } from "./embed";
import { MODEL, TEST_MODEL } from "./embedding";
import { splitRules } from "./passages";
import { databaseError, toolError, untrusted } from "./replies";
import { hasRole, type TenantContext } from "./tenant";

const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const FAILED = "The search could not run. Wait a moment, then try again.";

// The lowest similarity that counts as an answer. It depends on the model.
// shortcut: 0.5 is the book's starting point for bge-m3; tune both on the question set (evals/retrieval.json).
const THRESHOLD: Record<string, number> = { [MODEL]: 0.5, [TEST_MODEL]: 0.3 };

const NOT_COVERED = "Your company's policies do not cover this. Say so plainly, and do not answer from general knowledge.";
const NOT_LOADED = "No policy documents are loaded for your company, so there is nothing to search. Tell the user an admin needs to add them, and do not answer from general knowledge.";

// org_id is filtered here as well as by row-level security, and only vectors from the same model are compared.
const PASSAGES_SQL = `select d.name as document, p.line, p.content, (1 - (p.embedding <=> $2::vector))::float8 as similarity
  from public.policy_passages p join public.policy_documents d on d.org_id = p.org_id and d.document_id = p.document_id
  where p.org_id = $1 and p.embedding_model = $3
  order by p.embedding <=> $2::vector, d.name, p.line limit 3`;

const PRODUCTS_SQL = `select p.name, c.name as category, p.price, p.description, (1 - (p.description_embedding <=> $2::vector))::float8 as similarity
  from public.products p join public.categories c on c.org_id = p.org_id and c.category_id = p.category_id
  where p.org_id = $1 and p.description_embedding_model = $3
  order by p.description_embedding <=> $2::vector, p.name limit $4`;

const MAX_CHARACTERS = 20_000;
const MAX_RULES = 100;

// One statement for all the rules, so a long document does not make a round trip for each.
const INSERT_PASSAGES_SQL = `insert into public.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
  select $1, $2, r.line, r.content, r.embedding::vector, $3 from json_to_recordset($4::json) as r(line int, content text, embedding text)`;

type Passage = { document: string; line: number; content: string; similarity: number };
type Product = { name: string; category: string; price: number; description: string; similarity: number };

export function registerSearchTools(server: McpServer, ctx: TenantContext) {
  server.registerTool(
    "search_sales_policy",
    {
      title: "Search the sales policies",
      description:
        "Search your company's written policies (discounts, returns, credit terms) by meaning. Use for any question about what is allowed or what the rule is; ask it in the user's own words. Returns up to three rules with document and line. Cite the document and line of every rule you use. If abstained is true, say the policies do not cover it. A returned rule may still not answer the question: read it before relying on it. Not for sales figures (answer_business_question) or finding products (find_products).",
      inputSchema: z.strictObject({ question: z.string().trim().min(3).max(500).describe("The question, in the user's own words.") }),
      outputSchema: z.object({
        passages: z.array(z.object({ document: z.string(), line: z.number().int(), content: z.string(), similarity: z.number() })),
        abstained: z.boolean(),
        message: z.string().optional(),
      }),
      annotations,
    },
    async ({ question }) => {
      try {
        // Embedded before the transaction opens, so a slow model call holds no connection.
        const { model, vectors } = await embed([question]);
        const { rows } = await forTenant(ctx, (db) => db.query<Passage>(PASSAGES_SQL, [ctx.orgId, JSON.stringify(vectors[0]), model]));
        const passages = rows.filter((row) => row.similarity >= THRESHOLD[model]);
        const result = passages.length ? { passages, abstained: false } : { passages, abstained: true, message: rows.length ? NOT_COVERED : NOT_LOADED };
        const text = passages.length
          ? untrusted(`${passages.length} rule(s). Cite document and line.`, result, "policy text")
          : `${result.message}\n${JSON.stringify(result)}`;
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return databaseError("search_sales_policy", error, FAILED);
      }
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find your company's products from a description of what is needed, such as 'something sweet to break a fast'. Returns the closest products first, even when none really fits: recommend one only if its description supports the need, otherwise say nothing suitable was found. Cite the product name and quote its description. Prices are in PKR. Not for policies (search_sales_policy) or sales figures.",
      inputSchema: z.strictObject({
        description: z.string().trim().min(3).max(500).describe("What the product is needed for, in the user's own words."),
        limit: z.number().int().min(1).max(10).default(3).describe("Maximum products to return."),
      }),
      outputSchema: z.object({
        products: z.array(z.object({ name: z.string(), category: z.string(), price: z.number(), description: z.string(), similarity: z.number() })),
      }),
      annotations,
    },
    async ({ description, limit }) => {
      try {
        const { model, vectors } = await embed([description]);
        const { rows } = await forTenant(ctx, (db) => db.query<Product>(PRODUCTS_SQL, [ctx.orgId, JSON.stringify(vectors[0]), model, limit]));
        const result = { products: rows };
        const summary = rows.length ? `${rows.length} closest product(s).` : "No products with descriptions are loaded for your company.";
        return { content: [{ type: "text", text: untrusted(summary, result, "product text") }], structuredContent: result };
      } catch (error) {
        return databaseError("find_products", error, FAILED);
      }
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Admins only. Save one policy document for your company so search_sales_policy can find its rules. The text is numbered rules, one per line ('1. ...'); only blank lines and # headings may sit between them. A document with the same name is replaced completely: every old rule is removed, so send the whole document, not just the changes. Only use text the user gave you and asked you to save. Members get a 403 error.",
      inputSchema: z.strictObject({
        name: z.string().max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lower-case words joined by hyphens, such as credit-terms.").describe("Document name, such as discounts, returns or credit-terms. The same name replaces that document."),
        text: z.string().min(1).max(MAX_CHARACTERS, `The document is too large: the limit is ${MAX_CHARACTERS} characters. Split it into two documents with different names.`).describe("The whole document."),
      }),
      outputSchema: z.object({ document: z.string(), passages: z.number().int(), replaced: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ name, text }) => {
      if (!hasRole(ctx, "admin", "owner")) {
        return toolError("403 Forbidden: only company admins can add or replace policy documents, and your role does not allow it. Ask an admin of your company.");
      }
      let rules: ReturnType<typeof splitRules>;
      try {
        rules = splitRules(text);
      } catch (error) {
        // Our own message about the user's own text, so it is safe to show.
        return toolError(`Nothing was saved. ${(error as Error).message}`);
      }
      if (rules.length > MAX_RULES) return toolError(`Nothing was saved. The document is too large: ${rules.length} rules, and the limit is ${MAX_RULES}. Split it into two documents with different names.`);
      try {
        // Embedded before the transaction: if the model fails, the old version stays.
        const { model, vectors } = await embed(rules.map((rule) => rule.content));
        const rows = JSON.stringify(rules.map((rule, i) => ({ ...rule, embedding: JSON.stringify(vectors[i]) })));
        const replaced = await forTenant(ctx, async (db) => {
          // Deleting the document removes its passages with it.
          const { rowCount } = await db.query("delete from public.policy_documents where org_id = $1 and name = $2", [ctx.orgId, name]);
          const added = await db.query<{ document_id: string }>("insert into public.policy_documents (org_id, name, added_by) values ($1, $2, $3) returning document_id", [ctx.orgId, name, ctx.userId]);
          await db.query(INSERT_PASSAGES_SQL, [ctx.orgId, added.rows[0].document_id, model, rows]);
          return Boolean(rowCount);
        });
        const result = { document: name, passages: rules.length, replaced };
        return { content: [{ type: "text", text: `${replaced ? "Replaced" : "Added"} ${name}: ${rules.length} rule(s).` }], structuredContent: result };
      } catch (error) {
        return databaseError("add_policy_document", error, "The document was not saved, and any earlier version is unchanged. Wait a moment, then try again.");
      }
    },
  );
}
