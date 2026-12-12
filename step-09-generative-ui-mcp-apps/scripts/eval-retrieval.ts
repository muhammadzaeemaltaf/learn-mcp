// Runs evals/retrieval.json against the real search query, on the database in .dev.vars.migrate.
//   EXPECTED_DB_HOST=<ep-...> npm run eval:retrieval              (the real model)
//   EXPECTED_DB_HOST=<ep-...> EMBEDDINGS=test npm run eval:retrieval
// Each policy set is loaded as a throwaway company inside a transaction that is rolled back, so nothing is left behind.
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import questions from "../evals/retrieval.json" with { type: "json" };
import { embedTexts } from "../src/embedding.ts";
import { type Hit, type Question, scoreRetrieval } from "../src/retrieval-eval.ts";
import { ITERATIVE_SCAN_SQL, PASSAGES_SQL, THRESHOLD } from "../src/search-sql.ts";
import { readPolicySet, workersAi } from "./policy-sets.ts";
import { checkTarget, SHARED } from "./targets.ts";

const useTest = process.env.EMBEDDINGS === "test";
const run = workersAi(useTest);
const { url } = checkTarget(process.env, SHARED);
console.log(`Evaluating on ${new URL(url).hostname}`);
const db = new Client({ connectionString: url });
await db.connect();
const results: { question: Question; top: Hit[] }[] = [];
let model = "";
try {
  for (const set of [...new Set(questions.map((q) => q.set))]) {
    const orgId = randomUUID();
    const documents = readPolicySet(set);
    const mine = questions.filter((q) => q.set === set) as Question[];
    const texts = [...documents.flatMap((d) => d.passages.map((p) => p.content)), ...mine.map((q) => q.question)];
    const embedded = await embedTexts(texts, run, useTest);
    model = embedded.model;
    let next = 0;
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      for (const { name, passages } of documents) {
        const { rows } = await db.query("insert into public.policy_documents (org_id, name, added_by) values ($1, $2, 'eval') returning document_id", [orgId, name]);
        for (const { line, content } of passages) {
          await db.query("insert into public.policy_passages (org_id, document_id, line, content, embedding, embedding_model) values ($1, $2, $3, $4, $5, $6)", [orgId, rows[0].document_id, line, content, JSON.stringify(embedded.vectors[next++]), model]);
        }
      }
      await db.query(ITERATIVE_SCAN_SQL);
      for (const question of mine) {
        const { rows } = await db.query<Hit>(PASSAGES_SQL, [orgId, JSON.stringify(embedded.vectors[next++]), model]);
        results.push({ question, top: rows });
      }
    } finally {
      await db.query("rollback");
    }
  }
} finally {
  await db.end();
}

const threshold = THRESHOLD[model];
for (const { question, top } of results) {
  const want = question.expect === "abstain" ? "abstain" : `${question.expect.document}:${question.expect.line}`;
  console.log(`\n${question.set}: ${question.question}  [expect ${want}]`);
  console.log(`  ${top.map((hit) => `${hit.document}:${hit.line} ${hit.similarity.toFixed(3)}`).join(" | ")}`);
}
const { found, answerable, abstained, offTopic } = scoreRetrieval(results, threshold);
console.log(`\nModel ${model}, threshold ${threshold}: found in the top three ${found}/${answerable}, abstained ${abstained}/${offTopic}.`);

// Where a threshold could sit: above every off-topic best match, and no higher than the weakest right answer.
const right = results.flatMap(({ question: { expect }, top }) => (expect === "abstain" ? [] : [top.find((h) => h.document === expect.document && h.line === expect.line)?.similarity ?? 0]));
const wrong = results.flatMap(({ question, top }) => (question.expect === "abstain" ? [top[0]?.similarity ?? 0] : []));
console.log(`Weakest expected passage ${Math.min(...right).toFixed(3)}; strongest off-topic match ${Math.max(...wrong).toFixed(3)}.`);
