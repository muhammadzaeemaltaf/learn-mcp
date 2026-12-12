// Pure helpers that put the company into every name the server stores or sends.
// No I/O here, so they can be tested without a database.
import { z } from "zod";

// A ':' in a part could write into another company's key space ("x:org:other:y"), so it is refused.
const PART = /^[A-Za-z0-9_.-]{1,128}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

type Company = { orgId: string };
type Person = Company & { userId: string };

function check(value: string, pattern: RegExp, what: string) {
  if (!pattern.test(value)) throw new Error(`Not a safe ${what} for a tenant name.`);
  return value;
}

/** KV key (or cache key) for one company: org:<orgId>:<part>:<part>. Needs at least one part. */
export function tenantKey(ctx: Company, ...parts: string[]) {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part.");
  return ["org", check(ctx.orgId, ID, "company ID"), ...parts.map((part) => check(part, PART, "key part"))].join(":");
}

/** Durable Object name. Per person by default; "org" is for company-wide state. Never built from tool input. */
export function tenantObjectName(ctx: Person | Company, scope: "user" | "org" = "user") {
  const org = `org:${check(ctx.orgId, ID, "company ID")}`;
  if (scope === "org") return org;
  if (!("userId" in ctx)) throw new Error("A per-user object name needs a user.");
  return `${org}:user:${check(ctx.userId, ID, "user ID")}`;
}

/** What every queue message, Workflow run, task and event carries. The handler re-checks it before touching data. */
export const TenantEnvelope = z.strictObject({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1),
});
export type TenantEnvelope = z.infer<typeof TenantEnvelope>;

export const envelopeOf = (ctx: TenantEnvelope): TenantEnvelope => ({ orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId });
