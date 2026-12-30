// What the embed script and the retrieval eval share: reading a policy set, and calling Workers AI from this machine.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MODEL } from "../src/embedding.ts";
import { splitRules } from "../src/passages.ts";

export function readPolicySet(set: string) {
  const folder = join(import.meta.dirname, "../policies", set);
  return readdirSync(folder)
    .filter((file) => file.endsWith(".md"))
    .map((file) => ({ name: file.slice(0, -3), passages: splitRules(readFileSync(join(folder, file), "utf8")) }));
}

/** The real model over REST. Not needed, and never called, with the test embedder. */
export function workersAi(useTest: boolean) {
  const { WORKERS_AI_API_TOKEN: token, WORKERS_AI_ACCOUNT_ID: account } = process.env;
  if (!useTest && (!token || !account)) throw new Error("Put WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID in .dev.vars.workers-ai.");
  return async (batch: string[]) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: batch }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`Workers AI answered ${response.status}.`);
    return ((await response.json()) as { result?: unknown }).result;
  };
}
