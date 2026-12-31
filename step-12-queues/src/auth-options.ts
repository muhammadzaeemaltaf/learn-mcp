import { cimd, type CimdOptions } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";

// Shared by the Worker and the schema generator, so the D1 tables always match
// the plugins that use them. Keep it free of Workers-only imports.
export type AuthDeps = {
  db: D1Database;
  /** Public origin of this Worker, without a trailing slash. */
  baseURL: string;
  secret: string;
  google: { clientId: string; clientSecret: string };
  fetchClientMetadataResource: CimdOptions["fetchClientMetadataResource"];
  isMetadataDocumentUrlAllowed?: CimdOptions["isMetadataDocumentUrlAllowed"];
};

// Shared by the plugin and by the adapter the company tools use, so both read the same settings.
export const ORGANIZATION_OPTIONS = { creatorRole: "admin", allowUserToCreateOrganization: false } as const;

export async function companiesOf(db: D1Database, userId: string) {
  const { results } = await db
    .prepare(
      `select o.id, o.name, m.role from member m join organization o on o.id = m.organizationId
       where m.userId = ? order by m.createdAt`,
    )
    .bind(userId)
    .all<{ id: string; name: string; role: string }>();
  return results;
}

// One atomic batch (D1 has no interactive transactions), safe to repeat: it does
// nothing for a user who already belongs to a company.
async function ensureCompany(db: D1Database, userId: string) {
  const slug = `personal-${userId.toLowerCase()}`;
  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `insert into organization (id, name, slug, createdAt)
         select ?1, name || '''s company', ?2, ?3 from user
         where id = ?4 and not exists (select 1 from member where userId = ?4)
         on conflict (slug) do nothing`,
      )
      .bind(crypto.randomUUID(), slug, now, userId),
    db
      .prepare(
        `insert into member (id, organizationId, userId, role, createdAt)
         select ?1, id, ?2, 'admin', ?3 from organization
         where slug = ?4 and not exists (select 1 from member where userId = ?2)`,
      )
      .bind(crypto.randomUUID(), userId, now, slug),
  ]);
}

// Google is used only to sign in, so its tokens are never stored.
const withoutProviderTokens = async <T extends object>(account: T) => ({
  data: { ...account, accessToken: null, refreshToken: null, idToken: null },
});

export function authOptions(deps: AuthDeps) {
  const { db, baseURL, secret } = deps;
  const isMember = async (userId: string, orgId: unknown) =>
    typeof orgId === "string" && (await companiesOf(db, userId)).some((company) => company.id === orgId);

  return {
    baseURL,
    secret,
    // The OAuth token endpoint is /oauth2/token; the jwt plugin's own /token must be off.
    disabledPaths: ["/token"],
    // Google only: hashing passwords costs more CPU than the free Workers plan allows.
    emailAndPassword: { enabled: false },
    socialProviders: { google: { ...deps.google, prompt: "select_account" as const } },
    // Memory is per isolate on Workers, so limits are counted in D1.
    rateLimit: { enabled: true, storage: "database" },
    // Cloudflare sets this header; any other forwarded-for header can be forged.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    databaseHooks: {
      account: { create: { before: withoutProviderTokens }, update: { before: withoutProviderTokens } },
      session: {
        create: {
          // Runs at every sign-in, so a first sign-in gets a personal company.
          before: async (session) => {
            await ensureCompany(db, session.userId);
            const companies = await companiesOf(db, session.userId);
            // With several companies the user must pick one on /select-company.
            const only = companies.length === 1 ? companies[0].id : null;
            return { data: { ...session, activeOrganizationId: only } };
          },
        },
      },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: `${baseURL}/mcp`,
        loginPage: "/sign-in",
        consentPage: "/consent",
        scopes: ["openid", "profile", "email", "offline_access"],
        // Users only: no client_credentials, so every token belongs to a person.
        grantTypes: ["authorization_code", "refresh_token"],
        // Fallback for clients without Client ID Metadata Documents.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        rateLimit: { register: { window: 60, max: 5 } },
        // Remember seeded resources for the whole isolate.
        resourceSeedScope: "process",
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const companies = await companiesOf(db, user.id);
            const chosen = companies.some((company) => company.id === session.activeOrganizationId);
            // The client sends "continue", so only a verified membership counts.
            return !(chosen && (companies.length === 1 || isContinuation));
          },
          consentReferenceId: async ({ user, session }) => {
            const orgId = session.activeOrganizationId;
            if (!(await isMember(user.id, orgId))) {
              throw new APIError("BAD_REQUEST", { error: "access_denied", error_description: "Choose a company first." });
            }
            return orgId as string;
          },
        },
        // The company goes into the signed token. Throwing also stops a refresh
        // once the user has left that company.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !(await isMember(user.id, referenceId))) {
            throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "Not a member of this company." });
          }
          return { org_id: referenceId };
        },
      }),
      cimd({
        fetchClientMetadataResource: deps.fetchClientMetadataResource,
        isMetadataDocumentUrlAllowed: deps.isMetadataDocumentUrlAllowed,
        metadataProfile: "mcp-2026-07-28",
      }),
      organization(ORGANIZATION_OPTIONS),
    ],
  } satisfies BetterAuthOptions;
}
