// Builds the one statement the operator script runs. Every part is checked first, because wrangler takes the SQL as text.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BINDING = /^HYPERDRIVE_[A-Z0-9_]+$/;

export function buildTenantSql(orgId: string, tier: string, binding?: string) {
  if (!UUID.test(orgId)) throw new Error("Use the company ID from the organization table (a UUID).");
  if (tier === "shared") {
    if (binding) throw new Error("A shared company has no binding.");
    return `delete from tenants where org_id = '${orgId}'`; // no row means shared
  }
  if (tier !== "enterprise") throw new Error('The tier is "shared" or "enterprise".');
  if (!binding || !BINDING.test(binding)) throw new Error("An enterprise company needs a binding like HYPERDRIVE_ENTERPRISE.");
  return `insert into tenants (org_id, tier, hyperdrive_binding) values ('${orgId}', 'enterprise', '${binding}') on conflict (org_id) do update set tier = excluded.tier, hyperdrive_binding = excluded.hyperdrive_binding`;
}
