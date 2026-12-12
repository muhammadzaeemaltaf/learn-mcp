// The policy search query and its threshold, shared by the tool and the retrieval eval, so they cannot drift apart.
import { MODEL, TEST_MODEL } from "./embedding.ts";

// The lowest similarity that counts as an answer. It depends on the model.
// bge-m3 on evals/retrieval.json (11 Dec 2026): weakest right passage 0.65, strongest off-topic 0.37. On-topic questions
// the policies don't answer scored up to 0.64, so no threshold stops them all: the model must still read the rule.
// 0.57, not higher: "send back stock they already opened" scores 0.58 against the rule that allows it.
// Rerun npm run eval:retrieval after changing the model, the policies or this number.
export const THRESHOLD: Record<string, number> = { [MODEL]: 0.57, [TEST_MODEL]: 0.3 };

// Run first in the same transaction. The HNSW index finds neighbours before the company filter applies, so without
// this a big shared index could return fewer than three of a company's rules. "true": it ends with the transaction.
export const ITERATIVE_SCAN_SQL = "select set_config('hnsw.iterative_scan', 'strict_order', true)";

// org_id is filtered here as well as by row-level security, and only vectors from the same model are compared.
export const PASSAGES_SQL = `select d.name as document, p.line, p.content, (1 - (p.embedding <=> $2::vector))::float8 as similarity
  from public.policy_passages p join public.policy_documents d on d.org_id = p.org_id and d.document_id = p.document_id
  where p.org_id = $1 and p.embedding_model = $3
  order by p.embedding <=> $2::vector, d.name, p.line limit 3`;
