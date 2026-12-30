// A company's settings: stored in Neon under row-level security, cached in KV for a minute.
// The schema and the cache helpers are pure (a fake KV is enough to test them); only load and save touch the database.
import { z } from "zod";
import { forTenant } from "./db";
import type { TenantContext } from "./tenant";
import { tenantKey } from "./tenant-names";

export const Settings = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/, "Use a three-letter currency code in capitals, such as PKR."),
  fiscal_year_start_month: z.number().int().min(1).max(12).describe("1 = January ... 12 = December."),
  sales_threshold: z.number().min(0).max(1_000_000_000_000),
});
export type Settings = z.infer<typeof Settings>;

export const SettingsChange = Settings.partial();

// KV's shortest expiry is 60 seconds, and a minute-old value is fine for settings.
const TTL_SECONDS = 60;
type Kv = Pick<KVNamespace, "get" | "put" | "delete">;
type Company = Pick<TenantContext, "orgId">;

/** KV first, then the database, then fill KV. A missing row is never cached. */
export async function cachedSettings(kv: Kv, ctx: Company, load: () => Promise<Settings | null>): Promise<Settings | null> {
  const key = tenantKey(ctx, "settings");
  const hit = Settings.safeParse(await kv.get(key, "json"));
  if (hit.success) return hit.data;
  const fresh = await load();
  if (fresh) await kv.put(key, JSON.stringify(fresh), { expirationTtl: TTL_SECONDS });
  return fresh;
}

export const clearSettings = (kv: Kv, ctx: Company) => kv.delete(tenantKey(ctx, "settings"));

const SELECT = "select currency, fiscal_year_start_month, sales_threshold::float8 as sales_threshold from public.company_settings where org_id = $1";

export const loadSettings = (ctx: TenantContext) =>
  forTenant(ctx, async (db) => {
    const { rows } = await db.query(SELECT, [ctx.orgId]);
    return rows.length ? Settings.parse(rows[0]) : null;
  });

/** First time: every setting is needed, because there are no defaults. Later: any of them. */
export const saveSettings = (ctx: TenantContext, change: Partial<Settings>) =>
  forTenant(ctx, async (db): Promise<{ ok: true; settings: Settings } | { ok: false; missing: string[] }> => {
    const { rows } = await db.query(SELECT, [ctx.orgId]);
    const merged = { ...(rows[0] ?? {}), ...change };
    const parsed = Settings.safeParse(merged);
    if (!parsed.success) return { ok: false, missing: Object.keys(Settings.shape).filter((name) => !(name in merged)) };
    const s = parsed.data;
    await db.query(
      `insert into public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
       values ($1, $2, $3, $4, $5)
       on conflict (org_id) do update set currency = excluded.currency, fiscal_year_start_month = excluded.fiscal_year_start_month,
         sales_threshold = excluded.sales_threshold, updated_at = now(), updated_by = excluded.updated_by`,
      [ctx.orgId, s.currency, s.fiscal_year_start_month, s.sales_threshold, ctx.userId],
    );
    return { ok: true, settings: s };
  });
