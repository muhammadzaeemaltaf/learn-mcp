import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export const ORIGIN = "http://localhost:8787";

// A user in a company, plus a signing key in D1 shaped like Better Auth's.
export async function signedInMember(role = "admin") {
  await applyD1Migrations(env.AUTH_DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS);
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare("insert into jwks (id, publicKey, privateKey, createdAt) values ('test-key', ?, 'unused', ?)").bind(JSON.stringify(await exportJWK(publicKey)), now),
    env.AUTH_DB.prepare("insert into user (id, name, email, emailVerified, createdAt, updatedAt) values ('user-1', 'Test', 't@example.com', 1, ?1, ?1)").bind(now),
    env.AUTH_DB.prepare("insert into organization (id, name, slug, createdAt) values ('org-1', 'Test Co', 'test-co', ?)").bind(now),
    env.AUTH_DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values ('member-1', 'org-1', 'user-1', ?, ?)").bind(role, now),
  ]);
  type Overrides = { claims?: Record<string, unknown>; issuer?: string; audience?: string; expires?: string; typ?: string; key?: CryptoKey; sub?: string };
  const token = ({ claims, issuer = `${ORIGIN}/api/auth`, audience = `${ORIGIN}/mcp`, expires = "5m", typ = "at+jwt", key = privateKey, sub = "user-1" }: Overrides = {}) =>
    new SignJWT({ org_id: "org-1", azp: "client-1", scope: "openid", ...claims })
      .setProtectedHeader({ alg: "EdDSA", kid: "test-key", typ })
      .setSubject(sub)
      .setIssuer(issuer)
      .setAudience(audience)
      .setExpirationTime(expires)
      .sign(key);
  // Another person, or the same person in another company.
  const join = async (userId: string, orgId: string, role = "member") => {
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare("insert or ignore into user (id, name, email, emailVerified, createdAt, updatedAt) values (?1, ?1, ?1 || '@example.com', 1, ?2, ?2)").bind(userId, now),
      env.AUTH_DB.prepare("insert or ignore into organization (id, name, slug, createdAt) values (?1, ?1, ?1, ?2)").bind(orgId, now),
      env.AUTH_DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)").bind(`${orgId}-${userId}`, orgId, userId, role, now),
    ]);
    return token({ sub: userId, claims: { org_id: orgId } });
  };
  return { token, join };
}
