/// <reference types="vite/client" />
// The question set with the test embedder, with no database or network, so it can run anywhere.
// Cosine similarity here ranks exactly as pgvector's <=> does; the SQL itself is tested in test/tools/search.test.ts.
import { expect, it } from "vitest";
import questions from "../evals/retrieval.json";
import { TEST_MODEL, testVector } from "../src/embedding";
import { splitRules } from "../src/passages";
import { type Question, scoreRetrieval } from "../src/retrieval-eval";
import { THRESHOLD } from "../src/search-sql";

const policies = import.meta.glob("../policies/*/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

it("finds and abstains at least as well as it did before", () => {
  const results = (questions as Question[]).map((question) => {
    const wanted = testVector(question.question);
    const top = Object.entries(policies)
      .filter(([path]) => path.includes(`/${question.set}/`))
      .flatMap(([path, text]) =>
        splitRules(text).map(({ line, content }) => ({
          document: path.slice(path.lastIndexOf("/") + 1, -3),
          line,
          // Both vectors have length 1, so the dot product is the cosine similarity.
          similarity: testVector(content).reduce((sum, n, i) => sum + n * wanted[i], 0),
        })),
      )
      .sort((a, b) => b.similarity - a.similarity || a.document.localeCompare(b.document) || a.line - b.line)
      .slice(0, 3);
    return { question, top };
  });
  const score = scoreRetrieval(results, THRESHOLD[TEST_MODEL]);
  expect(score).toMatchObject({ answerable: 10, offTopic: 2 });
  // The word-matching test embedder finds only half. Raise these when it gets better; never lower them to pass.
  // Search quality is measured with the real model: npm run eval:retrieval.
  expect(score.found).toBeGreaterThanOrEqual(5);
  expect(score.abstained).toBeGreaterThanOrEqual(2);
});
