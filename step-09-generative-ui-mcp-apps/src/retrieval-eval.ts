// Scores a retrieval question set. No imports, so the eval script and the test count the same way.
export type Question = { set: string; question: string; expect: "abstain" | { document: string; line: number } };
export type Hit = { document: string; line: number; similarity: number };

/** `top` is the three nearest passages, before the threshold. */
export function scoreRetrieval(results: { question: Question; top: Hit[] }[], threshold: number) {
  const score = { found: 0, answerable: 0, abstained: 0, offTopic: 0 };
  for (const { question, top } of results) {
    const kept = top.filter((hit) => hit.similarity >= threshold);
    const { expect } = question;
    if (expect === "abstain") {
      score.offTopic++;
      if (kept.length === 0) score.abstained++;
    } else {
      score.answerable++;
      if (kept.some((hit) => hit.document === expect.document && hit.line === expect.line)) score.found++;
    }
  }
  return score;
}
