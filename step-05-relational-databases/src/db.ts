import { env, waitUntil } from "cloudflare:workers";
import { Client } from "pg";

/** Runs fn on a connection of its own. Workers cannot share sockets between requests, so never keep a Client. */
export async function withDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 10_000, query_timeout: 10_000 });
  // Without a listener, a dropped connection is an unhandled error.
  db.on("error", (error) => console.error("Database connection error:", error.message));
  try {
    await db.connect();
    return await fn(db);
  } finally {
    // Closing need not delay the reply.
    waitUntil(db.end());
  }
}
