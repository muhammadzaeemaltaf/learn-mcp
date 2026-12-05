import { env, waitUntil } from "cloudflare:workers";
import { Client } from "pg";
import type { TenantContext } from "./tenant";
import { routeTenant } from "./tenant-route";

// Not exported: tools can only reach a database through forTenant.
// Workers cannot share sockets between requests, so never keep a Client.
async function withDb<T>(connectionString: string, fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString, connectionTimeoutMillis: 10_000, query_timeout: 10_000 });
  let closing = false;
  // Without a listener, a dropped connection is an unhandled error. Code only: messages can name rows and hosts.
  // In Workers, pg also reports our own close as an error, so that one is not logged.
  db.on("error", (error: Error & { code?: string }) => {
    if (!closing) console.error("Database connection error:", error.code ?? error.name);
  });
  try {
    await db.connect();
    return await fn(db);
  } finally {
    // Closing need not delay the reply.
    closing = true;
    waitUntil(db.end());
  }
}

/**
 * Runs fn in one transaction that can see and write only ctx's company, on that company's own database
 * (shared or dedicated). The context comes from the verified token; tools pass it on and never read its tier.
 */
export async function forTenant<T>(ctx: Pick<TenantContext, "orgId" | "tier" | "hyperdriveBinding">, fn: (db: Client) => Promise<T>): Promise<T> {
  // An empty company would match rows whose org_id is empty.
  if (!ctx.orgId) throw new Error("forTenant needs a company.");
  // Same transaction and company setting on both tiers: the dedicated database has the same row-level security.
  const { connectionString } = routeTenant(ctx, env as unknown as Record<string, unknown>);
  return withDb(connectionString, async (db) => {
    await db.query("begin");
    try {
      // "true" ends the setting with the transaction, so a pooled connection never carries it over.
      await db.query("select set_config('app.tenant_id', $1, true)", [ctx.orgId]);
      const result = await fn(db);
      // Postgres answers COMMIT with ROLLBACK if a statement failed and fn swallowed the error.
      const { command } = await db.query("commit");
      if (command !== "COMMIT") throw new Error("The transaction was rolled back.");
      return result;
    } catch (error) {
      // The first error matters, not a failed rollback.
      await db.query("rollback").catch(() => {});
      throw error;
    }
  });
}
