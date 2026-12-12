// The Worker's embed(): Workers AI through the AI binding, or the test embedder when EMBEDDINGS=test.
import { env } from "cloudflare:workers";
import { embedTexts, MODEL } from "./embedding";

// Only the test config sets EMBEDDINGS, so the deployed Worker always uses the real model.
export const embed = (texts: string[]) =>
  embedTexts(texts, (batch) => env.AI.run(MODEL, { text: batch }), (env as { EMBEDDINGS?: string }).EMBEDDINGS === "test");
