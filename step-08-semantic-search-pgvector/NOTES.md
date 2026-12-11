https://learn-mcp-step-08.zaeem-learn.workers.dev/mcp

# Step 8: Search by meaning with pgvector

Stockroom's customers ask questions their tables can't answer (discount limits, return rules, what a product is for). This step adds search by meaning inside the same Neon databases and under the same forced row-level security as the sales data. Every answer cites the document and line, and the search abstains when nothing is close enough.

## What was built

- Migration 0007: `vector` extension, `policy_documents`, `policy_passages` (`org_id`, `document_id`, `line`, `content`, `embedding vector(1024)`, `embedding_model`), and `products.description` plus `description_embedding`. Forced RLS with USING and WITH CHECK. The Worker's role gets select, insert and delete on the two new tables, no update and no truncate.
- Migration 0008: `products.description_embedding_model`, so test and real vectors are never compared.
- Migration 0009: an HNSW index on the passage embeddings (see "Indexes and cost").
- Embeddings: `@cf/baai/bge-m3` on Workers AI through the `AI` binding. `embed()` throws unless every vector has 1,024 numbers. A deterministic test embedder (under its own model name) keeps unit tests free of network and Cloudflare login.
- Tools: `search_sales_policy` (read-only, three nearest passages with document, line and similarity, or `abstained: true`), `find_products` (read-only, products by meaning), `add_policy_document` (admin only, embeds first, then deletes the old version and inserts the new one in one transaction).
- Search runs inside `forTenant`, so the shared or dedicated database comes from the verified token and the company is set for that transaction. The query also filters on `org_id`. No tool takes a company id.
- Two sample policy sets: Cedar Ridge (shared tier, discount limit 10%) and Brightline (enterprise tier on its own Neon project, discount limit 20%), each with discounts, returns and credit terms.

## Evidence

- Retrieval question set (`evals/retrieval.json`, 12 questions, six per company), real bge-m3: 10 of 10 answers found in the top three, 2 of 2 off-topic questions abstained, at threshold 0.57.
- Deployed and tried as two companies (screenshots `claude.png` for Cedar Ridge and `chatgpt.png` for Brightline):
  - "Can I give a 15% discount to a new customer?": Cedar Ridge says no discount on a first order (discounts line 6); Brightline says up to 5% on a first order (discounts line 6). Same question, each company's own rule.
  - "A shop wants to send back stock they already opened": Cedar Ridge allows it only if damaged or defective (returns line 4); Brightline allows it within 7 days less a 10% fee (returns line 4).
  - "What are your opening hours on Friday?": Claude searched the policies and said the policies don't cover it. ChatGPT also refused to invent hours (see limits).
  - "Find me something sweet for breaking a fast": both found Dates 1kg through `find_products`.
- Test-suite run before the last prompts: 369 of 369 passed (worker 100, db 11, matrix 116, query-check 27, tenancy 115). Matrix later passed 125 of 125 with the new tools. Typecheck and the 106 no-database tests pass on the final code.

![Claude, Cedar Ridge](claude.png)

![ChatGPT, Brightline](chatgpt.png)

## Which check catches which bug

| Bug | Caught by |
| --- | --- |
| Search runs outside the tenant transaction, or as a role that skips RLS | RLS-based tenancy suite and matrix |
| A search query forgets its `org_id` filter | Only the owner-role leak test in `test/tools/search.test.ts` (RLS-based tests cannot see it) |
| Vectors from two models compared | `embedding_model` column; search reads only matching vectors |
| Retrieval gets worse after a change to splitting or policies | `npm run eval:retrieval`, and the regression test with the test embedder |

## Indexes and cost

- EXPLAIN as the Worker's role: with 12 rules Postgres filters to the company and sorts exactly (0.2 ms) even with the HNSW index present. With sorting and sequential scans switched off it does use the index, so the index works; the planner skips it at this size.
- On random test rows across 20 companies: 1,000 rows search in 0.3 ms (table 5.8 MB, index 8.2 MB); 10,000 rows in 7.6 ms (table 57 MB, index 82 MB). The index starts to matter when one company has many thousands of rules.
- The HNSW index is approximate and shared between companies, so a company filter applied after the search could return too few rows. Policy searches turn on pgvector's iterative scan to stop other companies' rows crowding out the signed-in company's.
- Cost per 1,000 passages: about 14 MB of storage with the index; about 20 Workers AI neurons (about $0.0002) for short rules, about 540 (about $0.006) if every rule were 2,000 characters. The free allowance is 10,000 neurons a day.

## Known limits

- The threshold cannot separate every uncovered question. At first I used 0.6, but a real question ("a shop wants to send back stock they already opened") scored 0.580 for Brightline and was wrongly refused, so I lowered it to 0.57. That keeps all 10 right answers but stops only 4 of the 8 near-miss questions I tried ("is there a discount for paying in cash?" scores 0.47 to 0.64). The model still has to read the returned rule. This rests on 12 questions plus 8 probes.
- The test embedder only matches shared words (5 of 10 found), so the regression test catches broken wiring or edited policies, not search quality.
- Hybrid (word) search was not added. It found all three made-up product codes where meaning search found one, but the question set and the sample products have no codes. Worth adding once products have real SKUs.
- `find_products` has no threshold, so it returns something even when nothing fits; its description tells the model to recommend only if the description supports the need. In the ChatGPT screenshot the model also added outside nutrition facts to the product answer.
- The ChatGPT opening-hours answer did not show the policy search being used; it said it had no opening-hours lookup. It did not invent hours, but it is weaker proof of abstention than the Claude one.
- `add_policy_document` replaces a document without asking for confirmation (the bootcamp adds that at step 16). A non-blank line that is not a heading or a numbered rule rejects the whole document. I did not try it from Claude or ChatGPT.
- No GitHub Actions workflow was written; the eval runs in the normal test run with the test embedder.
- Database tests had intermittent stalls in earlier steps; the full run passed when rerun.
- Free plan only; no 1102 CPU errors seen.

## Reflection

1. 
2. 
3. 
