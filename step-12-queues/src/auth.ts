import { betterAuth } from "better-auth";
import { env } from "cloudflare:workers";
import { authOptions } from "./auth-options";
import { fetchClientMetadataResource, isAllowedMetadataUrl } from "./cimd-fetch";

// Reused by later requests in this isolate. It is built from env alone: sessions,
// tokens, memberships and rate limits are read from D1 on each request, and its
// in-memory caches (client metadata, public keys) can be rebuilt at any time.
let ready: Auth | undefined;

export async function createAuth() {
  if (ready) return ready;
  const auth = betterAuth({
    ...authOptions({
      db: env.AUTH_DB,
      baseURL: env.BETTER_AUTH_URL,
      secret: env.BETTER_AUTH_SECRET,
      google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
      fetchClientMetadataResource,
      isMetadataDocumentUrlAllowed: isAllowedMetadataUrl,
    }),
    database: env.AUTH_DB,
  });
  // Cached only once initialised. Workers does not let one request wait on I/O
  // that another started, so a pending instance must never be shared.
  await auth.$context;
  ready = auth;
  return auth;
}

export type Auth = ReturnType<typeof betterAuth<ReturnType<typeof authOptions> & { database: D1Database }>>;
