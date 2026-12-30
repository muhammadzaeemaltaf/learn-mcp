// Text to vectors, with no imports, so the Worker, the embed script and the tests share one set of rules.
export const MODEL = "@cf/baai/bge-m3";
export const TEST_MODEL = "test-lexicon-v1";
export const DIMENSIONS = 1024;

// shortcut: the test embedder matches words, not meaning. It proves the wiring (company, citations, threshold),
// never search quality; measure that with the real model.
const SYNONYMS: Record<string, string> = { refund: "return", rebate: "discount", invoice: "credit", pay: "payment" };
const IGNORED = new Set("a an and are at be by can do for i if in is it may my no of on or our the to we with".split(" "));

/** Same text, same numbers, on any machine, with no network. */
export function testVector(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const raw of text.toLowerCase().replaceAll("purchase order", "po").match(/[a-z0-9]+/g) ?? []) {
    const stem = raw.length > 3 ? raw.replace(/s$/, "") : raw;
    if (IGNORED.has(stem)) continue;
    let hash = 2166136261; // FNV-1a
    for (const char of SYNONYMS[stem] ?? stem) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    vector[(hash >>> 0) % DIMENSIONS] += 1;
  }
  const length = Math.hypot(...vector);
  // Cosine distance is undefined for an all-zero vector.
  if (!length) return vector.with(0, 1);
  return vector.map((n) => n / length);
}

/** Throws unless the model returned one vector of 1,024 numbers for every text. */
export function checkVectors(output: unknown, count: number): number[][] {
  const data = (output as { data?: unknown } | null)?.data;
  if (!Array.isArray(data) || data.length !== count) throw new Error(`The embedding model returned ${Array.isArray(data) ? data.length : "no"} vectors for ${count} texts.`);
  for (const vector of data) {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS || !vector.every(Number.isFinite)) {
      throw new Error(`An embedding is not ${DIMENSIONS} numbers (got ${Array.isArray(vector) ? vector.length : typeof vector}).`);
    }
  }
  return data as number[][];
}

/** `run` calls the real model; it is not called when `useTest` is true. Always store the returned model with the vectors. */
export async function embedTexts(texts: string[], run: (batch: string[]) => Promise<unknown>, useTest: boolean) {
  if (useTest) return { model: TEST_MODEL, vectors: texts.map(testVector) };
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += 50) {
    const batch = texts.slice(i, i + 50);
    vectors.push(...checkVectors(await run(batch), batch.length));
  }
  return { model: MODEL, vectors };
}
