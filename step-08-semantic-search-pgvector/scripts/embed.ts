// Loads one policy set into one company, and embeds that company's product descriptions.
//   npm run embed -- <company id> <cedar|brightline> [--target HYPERDRIVE_ENTERPRISE]
// Needs WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID in .dev.vars.workers-ai (or EMBEDDINGS=test).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { embedTexts, MODEL } from "../src/embedding.ts";
import { splitRules } from "../src/passages.ts";
import { checkTarget, parseTargetArgs } from "./targets.ts";

const { target, rest } = parseTargetArgs(process.argv.slice(2));
const [orgId = "", set = ""] = rest;
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orgId) || !/^[a-z]+$/.test(set)) {
  throw new Error("Usage: npm run embed -- <company id> <cedar|brightline> [--target HYPERDRIVE_ENTERPRISE]");
}
const folder = join(import.meta.dirname, "../policies", set);
const documents = readdirSync(folder)
  .filter((file) => file.endsWith(".md"))
  .map((file) => ({ name: file.slice(0, -3), passages: splitRules(readFileSync(join(folder, file), "utf8")) }));

const useTest = process.env.EMBEDDINGS === "test";
const { WORKERS_AI_API_TOKEN: token, WORKERS_AI_ACCOUNT_ID: account } = process.env;
if (!useTest && (!token || !account)) throw new Error("Put WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID in .dev.vars.workers-ai.");
async function run(batch: string[]) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: batch }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`Workers AI answered ${response.status}.`);
  return ((await response.json()) as { result?: unknown }).result;
}

const { url } = checkTarget(process.env, target);
console.log(`Embedding into ${new URL(url).hostname}`);
const db = new Client({ connectionString: url });
await db.connect();
/** The owner role skips row-level security here, so every statement below also filters on org_id. */
async function asCompany<T>(fn: () => Promise<T>) {
  await db.query("begin");
  try {
    await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn();
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}
try {
  const { rows: products } = await asCompany(() =>
    db.query<{ product_id: number; description: string }>("select product_id, description from public.products where org_id = $1 and description is not null order by 1", [orgId]),
  );
  // Embed before the write transaction, so a slow or failed model call holds no locks and changes nothing.
  const texts = [...documents.flatMap((d) => d.passages.map((p) => p.content)), ...products.map((p) => p.description)];
  const { model, vectors } = await embedTexts(texts, run, useTest);
  await asCompany(async () => {
    let next = 0;
    for (const { name, passages } of documents) {
      await db.query("delete from public.policy_documents where org_id = $1 and name = $2", [orgId, name]);
      const { rows } = await db.query<{ document_id: string }>("insert into public.policy_documents (org_id, name, added_by) values ($1, $2, 'embed-script') returning document_id", [orgId, name]);
      for (const { line, content } of passages) {
        await db.query("insert into public.policy_passages (org_id, document_id, line, content, embedding, embedding_model) values ($1, $2, $3, $4, $5, $6)", [orgId, rows[0].document_id, line, content, JSON.stringify(vectors[next++]), model]);
      }
    }
    for (const { product_id } of products) {
      await db.query("update public.products set description_embedding = $3, description_embedding_model = $4 where org_id = $1 and product_id = $2", [orgId, product_id, JSON.stringify(vectors[next++]), model]);
    }
  });
  console.log(`Loaded ${documents.length} documents (${texts.length - products.length} passages) and ${products.length} product embeddings with ${model}.`);
  if (products.length === 0) console.log("This company has no described products. Run npm run db:seed for it, then embed again.");
} finally {
  await db.end();
}
