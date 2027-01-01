// The one place a request's company, person, role and tier are decided.
// orgId and userId come from the verified token only; role and tier come from D1 on every request,
// so a removed member or a demoted admin loses access on the next call.
export { envelopeOf, tenantKey, tenantObjectName, TenantEnvelope } from "./tenant-names";

export type Tier = "shared" | "enterprise";

// hyperdriveBinding is read by the database router only. Tools never look at tier or hyperdriveBinding.
export type TenantContext = { orgId: string; userId: string; role: string; tier: Tier; hyperdriveBinding: string | null; requestId: string };

/** Just what resolveTenant needs from D1, so tests can pass a fake. */
export type TenantDb = Pick<D1Database, "prepare">;

/** Returns null when the user is not (or no longer) a member of the company. */
export async function resolveTenant(db: TenantDb, claims: { userId: string; orgId: string }): Promise<TenantContext | null> {
  const row = await db
    .prepare(
      `select m.role, t.tier, t.hyperdrive_binding from member m left join tenants t on t.org_id = m.organizationId
       where m.userId = ? and m.organizationId = ?`,
    )
    .bind(claims.userId, claims.orgId)
    .first<{ role: string; tier: string | null; hyperdrive_binding?: string | null }>();
  if (!row) return null;
  // No tenants row means the shared tier. An enterprise row must name its database (a table check enforces it).
  if (row.tier !== null && row.tier !== "shared" && row.tier !== "enterprise") throw new Error("Unknown tier in the tenants table.");
  return { orgId: claims.orgId, userId: claims.userId, role: row.role, tier: row.tier ?? "shared", hyperdriveBinding: row.hyperdrive_binding ?? null, requestId: crypto.randomUUID() };
}

/** A company's database, whoever is asking. Only for work that must run after its starter lost access. */
export async function companyRoute(db: TenantDb, orgId: string): Promise<Pick<TenantContext, "tier" | "hyperdriveBinding">> {
  const row = await db.prepare("select tier, hyperdrive_binding from tenants where org_id = ?").bind(orgId).first<{ tier: string; hyperdrive_binding: string | null }>();
  if (row && row.tier !== "shared" && row.tier !== "enterprise") throw new Error("Unknown tier in the tenants table.");
  return { tier: (row?.tier ?? "shared") as Tier, hyperdriveBinding: row?.hyperdrive_binding ?? null };
}

/** A member can hold several roles, stored comma-separated. */
export const hasRole = (ctx: Pick<TenantContext, "role">, ...roles: string[]) =>
  ctx.role.split(",").some((role) => roles.includes(role.trim()));
