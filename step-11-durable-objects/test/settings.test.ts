import { describe, expect, it } from "vitest";
import { cachedSettings, clearSettings, Settings, SettingsChange } from "../src/settings";

const good = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 100000 };

// A fake KV that records what was asked of it.
function fakeKv() {
  const store = new Map<string, string>();
  const log: string[] = [];
  return {
    store,
    log,
    get: async (key: string) => {
      log.push(`get ${key}`);
      const value = store.get(key);
      return value === undefined ? null : JSON.parse(value);
    },
    put: async (key: string, value: string, options?: { expirationTtl?: number }) => {
      log.push(`put ${key} ttl=${options?.expirationTtl}`);
      store.set(key, value);
    },
    delete: async (key: string) => {
      log.push(`delete ${key}`);
      store.delete(key);
    },
  } as unknown as Pick<KVNamespace, "get" | "put" | "delete"> & { store: Map<string, string>; log: string[] };
}

describe("Settings", () => {
  it("accepts a complete, valid set", () => {
    expect(Settings.parse(good)).toEqual(good);
  });
  it("refuses a bad currency, month or threshold, and unknown keys", () => {
    for (const bad of [{ currency: "pkr" }, { currency: "PKRS" }, { fiscal_year_start_month: 0 }, { fiscal_year_start_month: 13 }, { fiscal_year_start_month: 6.5 }, { sales_threshold: -1 }, { org_id: "org-2" }]) {
      expect(Settings.safeParse({ ...good, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it("allows a partial change but still refuses unknown keys", () => {
    expect(SettingsChange.safeParse({ sales_threshold: 5 }).success).toBe(true);
    expect(SettingsChange.safeParse({ currency: "USD", org_id: "org-2" }).success).toBe(false);
  });
});

describe("cachedSettings", () => {
  it("loads once, caches for a minute under the company's key, then serves from the cache", async () => {
    const kv = fakeKv();
    let loads = 0;
    const load = async () => (loads++, good);
    expect(await cachedSettings(kv, { orgId: "org-a" }, load)).toEqual(good);
    expect(await cachedSettings(kv, { orgId: "org-a" }, load)).toEqual(good);
    expect(loads).toBe(1);
    expect(kv.log).toContain("put org:org-a:settings ttl=60");
  });
  it("never caches a missing row, so the first update shows at once", async () => {
    const kv = fakeKv();
    expect(await cachedSettings(kv, { orgId: "org-a" }, async () => null)).toBeNull();
    expect(kv.store.size).toBe(0);
  });
  it("ignores a cached value that is not valid settings and loads again", async () => {
    const kv = fakeKv();
    kv.store.set("org:org-a:settings", JSON.stringify({ currency: "x" }));
    expect(await cachedSettings(kv, { orgId: "org-a" }, async () => good)).toEqual(good);
  });
  it("keeps two companies apart", async () => {
    const kv = fakeKv();
    await cachedSettings(kv, { orgId: "org-a" }, async () => good);
    let loadedB = false;
    await cachedSettings(kv, { orgId: "org-b" }, async () => ((loadedB = true), { ...good, currency: "USD" }));
    expect(loadedB).toBe(true);
    expect([...kv.store.keys()].sort()).toEqual(["org:org-a:settings", "org:org-b:settings"]);
  });
  it("is cleared by clearSettings, for that company only", async () => {
    const kv = fakeKv();
    await cachedSettings(kv, { orgId: "org-a" }, async () => good);
    await cachedSettings(kv, { orgId: "org-b" }, async () => good);
    await clearSettings(kv, { orgId: "org-a" });
    expect([...kv.store.keys()]).toEqual(["org:org-b:settings"]);
  });
});
