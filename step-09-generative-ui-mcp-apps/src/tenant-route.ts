// Picks the database for a company. Pure: it takes the bindings as an argument, so it needs no database to test.
import type { TenantContext } from "./tenant";

export class TenantRoutingError extends Error {
  override name = "TenantRoutingError";
}

// Only these names can ever be chosen. The name comes from D1, so it is checked like any other input:
// it can never be HYPERDRIVE (shared), AUTH_DB or any binding that is not a dedicated database.
const DEDICATED = /^HYPERDRIVE_[A-Z0-9_]+$/;

const isHyperdrive = (value: unknown): value is { connectionString: string } =>
  typeof value === "object" && value !== null && typeof (value as { connectionString?: unknown }).connectionString === "string";

/** Shared companies use HYPERDRIVE. An enterprise company uses the binding its tenants row names, and never falls back to shared. */
export function routeTenant(ctx: Pick<TenantContext, "tier" | "hyperdriveBinding">, env: Record<string, unknown>) {
  if (ctx.tier === "shared") {
    if (!isHyperdrive(env.HYPERDRIVE)) throw new TenantRoutingError("The shared database binding is missing.");
    return env.HYPERDRIVE;
  }
  const name = ctx.hyperdriveBinding;
  if (!name || !DEDICATED.test(name)) throw new TenantRoutingError("This enterprise company names no valid database binding.");
  const binding = env[name];
  if (!isHyperdrive(binding)) throw new TenantRoutingError("This enterprise company's database binding is not configured.");
  return binding;
}
