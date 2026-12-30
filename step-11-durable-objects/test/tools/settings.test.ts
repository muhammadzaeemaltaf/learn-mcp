// Company settings on the Neon test branch: each company sees and changes its own row, through the tools and the cache.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { A, B, bindings, connect, rawCall, twoCompanies } from "./setup";

let tokenA: string; // admin of company A
let tokenB: string; // member of company B
let owner: Client;

beforeAll(async () => {
  ({ tokenA, tokenB } = await twoCompanies(async () => {}));
  owner = await connect(bindings.OWNER_URL);
}, 180_000);
afterAll(async () => {
  await owner?.end();
});

const settingsOf = async (org: string) => (await owner.query("select currency, fiscal_year_start_month, sales_threshold::float8 as sales_threshold from public.company_settings where org_id = $1", [org])).rows[0];
const get = async (token: string) => (await rawCall(token, "get_company_settings", {})).structuredContent?.settings;

describe("company settings", () => {
  it("each company reads its own row and nothing of the other's", async () => {
    const a = await get(tokenA);
    expect(a).toEqual({ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 100000 });
    const b = await rawCall(tokenB, "get_company_settings", {});
    expect(b.structuredContent.settings).toEqual({ currency: "USD", fiscal_year_start_month: 1, sales_threshold: 999999999 });
    expect(JSON.stringify(a)).not.toContain("USD");
    expect(JSON.stringify(b)).not.toContain("PKR");
  });

  it("an update shows at once even after a cached read, and leaves the other company's row alone", async () => {
    await get(tokenA); // fills the cache
    const result = await rawCall(tokenA, "update_company_settings", { sales_threshold: 123.5 });
    expect(result.isError).toBeUndefined();
    expect((await get(tokenA)).sales_threshold).toBe(123.5);
    expect(await settingsOf(A)).toMatchObject({ currency: "PKR", sales_threshold: 123.5 });
    expect(await settingsOf(B)).toEqual({ currency: "USD", fiscal_year_start_month: 1, sales_threshold: 999999999 });
  });

  it("the cache holds only this company's row, under its own key, for about a minute", async () => {
    // An earlier test cached B's own row; clear it so only A's read can fill a key here.
    await env.SETTINGS_KV.delete(`org:${B}:settings`);
    await get(tokenA);
    const key = `org:${A}:settings`;
    expect(await env.SETTINGS_KV.get(key, "json")).toMatchObject({ currency: "PKR" });
    expect(await env.SETTINGS_KV.get(`org:${B}:settings`)).toBeNull();
  });

  it("a member cannot change settings, and nothing changes", async () => {
    const result = await rawCall(tokenB, "update_company_settings", { currency: "EUR" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("403 Forbidden: only company admins can");
    expect((await settingsOf(B)).currency).toBe("USD");
  });

  it("refuses values the table would refuse, before they reach it", async () => {
    for (const bad of [{ currency: "pkr" }, { fiscal_year_start_month: 13 }, { sales_threshold: -5 }, {}]) {
      expect((await rawCall(tokenA, "update_company_settings", bad)).isError, JSON.stringify(bad)).toBe(true);
    }
    expect((await settingsOf(A)).currency).toBe("PKR");
  });

  it("a company with no settings row is told so, never given defaults, and its first update needs all three", async () => {
    await owner.query("delete from public.company_settings where org_id = $1", [A]);
    await env.SETTINGS_KV.delete(`org:${A}:settings`);
    const none = await rawCall(tokenA, "get_company_settings", {});
    expect(none.isError).toBe(true);
    expect(none.content[0].text).toContain("no settings yet");
    const partial = await rawCall(tokenA, "update_company_settings", { currency: "USD" });
    expect(partial.isError).toBe(true);
    expect(partial.content[0].text).toMatch(/fiscal_year_start_month.*sales_threshold|sales_threshold.*fiscal_year_start_month/);
    expect(await settingsOf(A)).toBeUndefined();
    const full = await rawCall(tokenA, "update_company_settings", { currency: "USD", fiscal_year_start_month: 4, sales_threshold: 50 });
    expect(full.isError).toBeUndefined();
    expect(await settingsOf(A)).toEqual({ currency: "USD", fiscal_year_start_month: 4, sales_threshold: 50 });
  });
});
