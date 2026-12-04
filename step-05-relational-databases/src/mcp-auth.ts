// Guards /mcp. It does not build Better Auth: a request costs one signature check
// and one D1 query, which keeps CPU low.
import { createResourceServerChallenge } from "@better-auth/oauth-provider";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { requestToResourceInput, verifyAccessTokenRequest } from "better-auth/oauth2";
import { env } from "cloudflare:workers";

/** Who is calling, as tool handlers see it. None of it comes from tool arguments. */
export type Identity = { userId: string; orgId: string; role: string };

// The library keeps the key set under this object for 5 minutes, and fetches it
// again (at most every 30 seconds) for an unknown key ID. Public keys only.
const keyCache = {};
const KEY_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

async function publicKeys() {
  // Never select privateKey here.
  const { results } = await env.AUTH_DB.prepare("select id, publicKey, alg, crv, expiresAt from jwks").all<{
    id: string;
    publicKey: string;
    alg: string | null;
    crv: string | null;
    expiresAt: string | null;
  }>();
  return {
    keys: results
      // Same rule as Better Auth's own /jwks: a rotated key stays valid for a grace period.
      .filter((key) => !key.expiresAt || Date.parse(key.expiresAt) + KEY_GRACE_MS > Date.now())
      .map((key) => ({ alg: key.alg ?? "EdDSA", ...(key.crv ? { crv: key.crv } : {}), ...JSON.parse(key.publicKey), kid: key.id })),
  };
}

// Browser-based clients must be able to read the challenge.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "WWW-Authenticate" };

function refuse(status: number, message: string, headers?: HeadersInit) {
  const all = new Headers(headers);
  for (const [name, value] of Object.entries({ ...CORS, "Content-Type": "application/json" })) all.set(name, value);
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }), { status, headers: all });
}

/** Returns the caller's verified identity, or the response that turns the request away. */
export async function authenticate(request: Request): Promise<Response | AuthInfo> {
  const resource = `${env.BETTER_AUTH_URL}/mcp`;
  try {
    const claims = await verifyAccessTokenRequest(requestToResourceInput(request), {
      jwksFetch: publicKeys,
      jwksCacheKey: keyCache,
      verifyOptions: {
        issuer: `${env.BETTER_AUTH_URL}/api/auth`,
        audience: resource,
        typ: "at+jwt",
        requiredClaims: ["sub", "azp", "exp", "org_id"],
      },
      // Sender-bound (DPoP) tokens are refused: replay protection would need a
      // database write per request, and neither Claude nor ChatGPT documents DPoP.
      dpop: { replayStore: { reserve: () => false } },
    });
    const { sub: userId, org_id: orgId } = claims;
    if (typeof userId !== "string" || typeof orgId !== "string") return refuse(403, "This token names no user or company.");
    // Looked up every time, so removal or demotion applies to the next call.
    const member = await env.AUTH_DB.prepare("select role from member where userId = ? and organizationId = ?")
      .bind(userId, orgId)
      .first<{ role: string }>();
    if (!member) return refuse(403, "You are no longer a member of this company. Connect again to choose another.");
    return {
      token: request.headers.get("authorization")!.split(" ")[1],
      clientId: String(claims.azp),
      scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
      expiresAt: claims.exp,
      extra: { userId, orgId, role: member.role } satisfies Identity,
    };
  } catch (error) {
    // A 401 whose WWW-Authenticate header points at the discovery document.
    const challenge = createResourceServerChallenge(error, resource, { challengeScopes: ["openid"], request });
    if (challenge) return refuse(challenge.statusCode, challenge.message, challenge.headers as HeadersInit);
    console.error(error);
    return refuse(503, "Sign-in could not be checked. Wait a moment, then try again.");
  }
}
