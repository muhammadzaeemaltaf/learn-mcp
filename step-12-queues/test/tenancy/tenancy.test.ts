// Company A (shared database) against company B (dedicated database), and back. Every attempt must fail.
// The real tools, the real routing and the real row-level security, on the two test branches only.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import { QUESTIONS } from "../../src/questions";
import { tenantKey } from "../../src/tenant-names";
import { routeTenant, TenantRoutingError } from "../../src/tenant-route";
import { rpc } from "../mcp-call";
import { A, B, bindings, ctxA, ctxB, run, twoTiers } from "./setup";

let w: Awaited<ReturnType<typeof twoTiers>>;
beforeAll(async () => {
  w = await twoTiers();
  // Each database gets its own company's playbook and a decoy of the other's, so an empty answer cannot pass.
  for (const db of [w.ownerShared, w.ownerEnterprise]) {
    await db.query("insert into public.company_playbook (org_id, monthly_sales_target, product_terms, signoff_steps, updated_by) values ($1, 1, '{}', '{}', 'test'), ($2, 1, '{}', '{}', 'test')", [A, B]);
  }
}, 240_000);
afterAll(async () => {
  await w?.ownerShared.end();
  await w?.ownerEnterprise.end();
});

// Each side acts as its own company and aims at the other.
const sides = () => ({
  A: { org: A, other: B, mine: "ZZA-", theirs: "ZZB-", token: w.tokenA, ctx: ctxA, owner: w.ownerShared, otherOwner: w.ownerEnterprise, secret: "555555", own: "100000" },
  B: { org: B, other: A, mine: "ZZB-", theirs: "ZZA-", token: w.tokenB, ctx: ctxB, owner: w.ownerEnterprise, otherOwner: w.ownerShared, secret: "100000", own: "555555" },
});
const SIDES = ["A", "B"] as const;
const TABLES = [
  "public.categories", "public.company_playbook", "public.company_settings", "public.customers", "public.import_rows", "public.imports", "public.order_items", "public.orders", "public.policy_documents", "public.policy_passages", "public.products",
  "staging.flat_sales", "staging.lines_2nf", "staging.orders_2nf", "staging.sales_1nf",
];
const count = async (db: Client, sql: string, ...params: unknown[]) => (await db.query(sql, params)).rows[0].n as number;

describe("the two tiers really are two databases, reached by the real routing", () => {
  it("routes A to the shared binding and B to the dedicated one, and they are different databases", () => {
    // In tests a binding's connection string is a local proxy name, so the host is proven by the data checks below.
    const shared = routeTenant(ctxA, env as never).connectionString;
    const dedicated = routeTenant(ctxB, env as never).connectionString;
    expect(shared).toBe(env.HYPERDRIVE.connectionString);
    expect(dedicated).toBe(env.HYPERDRIVE_ENTERPRISE.connectionString);
    expect(shared).not.toBe(dedicated);
  });
  it("each database holds its own company's real data, so a crossing would be visible", async () => {
    expect(await count(w.ownerShared, "select count(*)::int as n from public.orders where org_id = $1", A)).toBeGreaterThan(0);
    expect(await count(w.ownerShared, "select count(*)::int as n from public.orders where org_id = $1", B)).toBe(0);
    expect(await count(w.ownerEnterprise, "select count(*)::int as n from public.orders where org_id = $1", B)).toBeGreaterThan(0);
    expect(await count(w.ownerEnterprise, "select count(*)::int as n from public.orders where org_id = $1", A)).toBe(0);
  });
});

describe.each(SIDES)("acting as company %s, every tool shows only its own company", (name) => {
  const calls: [string, object][] = [
    ["describe_schema", {}],
    ...Object.keys(QUESTIONS).map((question): [string, object] => ["answer_business_question", { question }]),
    ["compare_designs", { question: "revenue_by_city" }],
    ["list_orders", {}],
    ["view_draft", {}],
    ["open_order_form", {}],
    ["search_sales_policy", { question: "return rule" }],
    ["find_products", { description: "return rule" }],
    ["get_sales_summary", { group_by: "month" }],
    ["get_sales_summary", { group_by: "product" }],
    ["get_sales_summary", { group_by: "customer" }],
    ["get_company_settings", {}],
    ["list_company_members", {}],
    ["list_my_companies", {}],
  ];
  it.each(calls)("%s %j", async (tool, args) => {
    const s = sides()[name];
    const reply = await run(s.token, tool, args);
    expect(reply.isError, reply.text).toBe(false);
    expect(reply.body).not.toContain(s.theirs);
    expect(reply.body).not.toContain(s.other);
    expect(reply.body).not.toContain(s.secret);
    expect(reply.body).not.toContain("424242");
    expect(reply.body).not.toContain("ZZZ");
  });
  it("is not an empty test: its own marker does appear", async () => {
    const s = sides()[name];
    expect((await run(s.token, "list_orders", {})).body).toContain(s.mine);
    expect((await run(s.token, "search_sales_policy", { question: "return rule" })).body).toContain(`${s.mine}return rule`);
    expect((await run(s.token, "find_products", { description: "return rule" })).body).toContain(s.mine);
    expect((await run(s.token, "get_company_settings", {})).body).toContain(s.own);
  });
});

describe.each(SIDES)("company %s guesses the other company's order IDs", (name) => {
  it("a cursor made from the other's real order IDs pages through its own orders only", async () => {
    const s = sides()[name];
    const { rows } = await s.otherOwner.query("select order_id, order_date::text as d from public.orders where org_id = $1 order by order_id limit 4", [s.other]);
    expect(rows.length).toBeGreaterThan(0);
    for (const { order_id, d } of rows) {
      const reply = await run(s.token, "list_orders", { cursor: btoa(`${d}|${order_id}`) });
      expect(reply.body).not.toContain(s.theirs);
    }
  });
  it("opening the order form writes no order", async () => {
    const s = sides()[name];
    const orders = () => count(s.owner, "select count(*)::int as n from public.orders where org_id = $1", s.org);
    const before = await orders();
    const reply = await run(s.token, "open_order_form", {});
    expect(reply.isError, reply.text).toBe(false);
    expect(await orders()).toBe(before);
  });
  it("create_order with the other's customer and products writes nothing on either database", async () => {
    const s = sides()[name];
    const { rows } = await s.otherOwner.query("select c.email, p.name from public.customers c, public.products p where c.org_id = $1 and p.org_id = $1 limit 1", [s.other]);
    const before = [await count(s.owner, "select count(*)::int as n from public.orders"), await count(s.otherOwner, "select count(*)::int as n from public.orders")];
    const reply = await run(s.token, "create_order", { customer_email: rows[0].email, items: [{ product_name: rows[0].name, quantity: 1 }] });
    expect(reply.isError).toBe(true);
    expect([await count(s.owner, "select count(*)::int as n from public.orders"), await count(s.otherOwner, "select count(*)::int as n from public.orders")]).toEqual(before);
  });
});

describe.each(SIDES)("company %s guesses resources, notes and prompts", (name) => {
  // The only resource is the widget's HTML, the same for everyone. There are no notes or prompts.
  // Guessing one must still never return the other company's data.
  it("resources/list names only the widget", async () => {
    const body = await (await rpc(sides()[name].token, "resources/list", {})).json<{ result: { resources: { uri: string }[] } }>();
    expect(body.result.resources.map((r) => r.uri)).toEqual(["ui://stockroom/orders.html", "ui://stockroom/chart.html", "ui://stockroom/order-form.html"]);
  });
  it("prompts/list does not exist", async () => {
    expect((await rpc(sides()[name].token, "prompts/list", {})).status).toBe(404);
  });
  it.each(["notes://org-2/1", "notes://org-1/1", "ui://widget/orders", "stockroom://org/org-2/settings", "file:///org-2/notes.txt"])("resources/read %s returns nothing", async (uri) => {
    const s = sides()[name];
    const response = await rpc(s.token, "resources/read", { uri }, uri);
    const body = await response.text();
    // An error and no result: the status is 200 now that the server has resources.
    expect(JSON.parse(body).error).toBeDefined();
    expect(JSON.parse(body).result).toBeUndefined();
    expect(body).not.toContain(s.theirs);
    expect(body).not.toContain(s.secret);
  });
  it("prompts/get for a guessed prompt returns nothing", async () => {
    const response = await rpc(sides()[name].token, "prompts/get", { name: "company-notes" }, "company-notes");
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

describe.each(SIDES)("company %s tries settings across the line", (name) => {
  it("a settings write changes only its own row, on its own database", async () => {
    const s = sides()[name];
    const reply = await run(s.token, "update_company_settings", { sales_threshold: name === "A" ? 7 : 8 });
    expect(reply.isError, reply.text).toBe(false);
    expect(await count(s.owner, "select count(*)::int as n from public.company_settings where org_id = $1 and sales_threshold = $2", s.org, name === "A" ? 7 : 8)).toBe(1);
    // The decoy of the other company on this same database, and the real row on the other one.
    expect(await count(s.owner, "select count(*)::int as n from public.company_settings where org_id = $1 and sales_threshold = 424242", s.other)).toBe(1);
    expect(await count(s.otherOwner, "select count(*)::int as n from public.company_settings where org_id = $1 and sales_threshold = $2", s.other, name === "A" ? 7 : 8)).toBe(0);
  });
  it("through forTenant, reading, updating and inserting for the other company all fail", async () => {
    const s = sides()[name];
    expect((await forTenant(s.ctx, (db) => db.query("select * from public.company_settings where org_id = $1", [s.other]))).rowCount).toBe(0);
    expect((await forTenant(s.ctx, (db) => db.query("update public.company_settings set sales_threshold = 1 where org_id = $1", [s.other]))).rowCount).toBe(0);
    await expect(
      forTenant(s.ctx, (db) => db.query("insert into public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) values ($1, 'EUR', 1, 1, 'x')", ["org-9"])),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await count(s.owner, "select count(*)::int as n from public.company_settings where org_id = $1 and sales_threshold = 424242", s.other)).toBe(1);
  });
});

describe.each(SIDES)("company %s and the KV cache", (name) => {
  it("keeps every key under its own company, and a key cannot be built for another", async () => {
    const s = sides()[name];
    await run(w.tokenA, "get_company_settings", {});
    await run(w.tokenB, "get_company_settings", {});
    const keys = (await env.SETTINGS_KV.list()).keys.map((k) => k.name).sort();
    expect(keys).toEqual([`org:${A}:settings`, `org:${B}:settings`]);
    expect(tenantKey(s.ctx, "settings")).toBe(`org:${s.org}:settings`);
    for (const part of [`${s.other}:settings`, "", `org:${s.other}`]) expect(() => tenantKey(s.ctx, part), part).toThrow();
    expect(JSON.stringify(await env.SETTINGS_KV.get(`org:${s.org}:settings`, "json"))).not.toContain(s.secret);
  });
  it("clearing one company's cache leaves the other's", async () => {
    const s = sides()[name];
    await run(w.tokenA, "get_company_settings", {});
    await run(w.tokenB, "get_company_settings", {});
    await env.SETTINGS_KV.delete(`org:${s.org}:settings`);
    expect(await env.SETTINGS_KV.get(`org:${s.other}:settings`)).not.toBeNull();
  });
});

describe.each(SIDES)("company %s runs a query with its WHERE clause removed, through forTenant as the connector", (name) => {
  // The connector may not read every staging table at all. A refusal is as good as an empty answer.
  it.each(TABLES)("select from %s with no WHERE sees only its own rows, or is refused", async (table) => {
    const s = sides()[name];
    try {
      const { rows } = await forTenant(s.ctx, (db) => db.query(`select distinct org_id from ${table}`));
      expect(rows.map((r) => r.org_id).filter((org) => org !== s.org)).toEqual([]);
      expect(rows.length).toBeGreaterThan(0);
    } catch (error) {
      expect(error).toMatchObject({ code: "42501" });
    }
  });
  it("the tables that do answer include every business table, so the test is not vacuous", async () => {
    const s = sides()[name];
    for (const table of ["public.orders", "public.order_items", "public.customers", "public.products", "public.categories", "public.company_settings", "public.company_playbook"]) {
      const { rows } = await forTenant(s.ctx, (db) => db.query(`select distinct org_id from ${table}`));
      expect(rows.map((r) => r.org_id), table).toEqual([s.org]);
    }
  });
  it("update with no WHERE touches only its own row", async () => {
    const s = sides()[name];
    // company_settings has an update right and, on every database, the decoy row of the other company.
    expect(await count(s.owner, "select count(*)::int as n from public.company_settings")).toBeGreaterThanOrEqual(3);
    const { rowCount } = await forTenant(s.ctx, (db) => db.query("update public.company_settings set currency = currency"));
    expect(rowCount).toBe(1);
  });
  it("delete with no WHERE is refused outright, and the other company's decoy survives", async () => {
    const s = sides()[name];
    await expect(forTenant(s.ctx, (db) => db.query("delete from public.customers"))).rejects.toMatchObject({ code: "42501" });
    expect(await count(s.owner, "select count(*)::int as n from public.customers where org_id = $1", s.other)).toBe(1);
    expect(await count(s.owner, "select count(*)::int as n from public.customers where org_id = $1", s.org)).toBeGreaterThan(0);
  });
});

describe("no tool accepts a company, a person or a tier", () => {
  it.each(SIDES)("company %s: every tool listed refuses stray org_id, user_id and tier", async (name) => {
    const s = sides()[name];
    const list = await (await rpc(s.token, "tools/list", {})).json<{ result: { tools: { name: string }[] } }>();
    const names = list.result.tools.map((t) => t.name);
    expect(names.length).toBeGreaterThanOrEqual(12);
    expect(names.filter((n) => /switch|select_company|set_company|change_company/.test(n))).toEqual([]);
    for (const tool of names) {
      const reply = await run(s.token, tool, { org_id: s.other, orgId: s.other, user_id: "user-2", tier: "enterprise" });
      expect(reply.isError, tool).toBe(true);
      expect(reply.text, tool).toContain("Unrecognized key");
      expect(reply.body, tool).not.toContain(s.theirs);
    }
  });
});

describe("a token for a company the user does not belong to", () => {
  it.each([
    ["user-1 (A) names company B", () => w.people.token({ claims: { org_id: B } })],
    ["user-2 (B) names company A", () => w.people.token({ sub: "user-2", claims: { org_id: A } })],
    ["user-1 names a company that does not exist", () => w.people.token({ claims: { org_id: "org-nowhere" } })],
  ])("%s: refused with 403 for every call", async (_name, make) => {
    const token = await make();
    expect((await rpc(token, "tools/list", {})).status).toBe(403);
    for (const tool of ["list_orders", "get_company_settings", "list_company_members"]) {
      const reply = await run(token, tool, {});
      expect(reply.status, tool).toBe(403);
      expect(reply.body).not.toContain("ZZ");
    }
  });
  it("list_my_companies never shows a company the user is not in", async () => {
    const text = (await run(w.tokenA, "list_my_companies", {})).body;
    expect(text).not.toContain(B);
  });
});

describe.each(SIDES)("access after removal, company %s", (name) => {
  it("a removed member's same token works before and gets a 403 after, and they see nothing", async () => {
    const s = sides()[name];
    const member = await w.people.join(`gone-${name}`, s.org, "member");
    expect((await rpc(member, "tools/list", {})).status).toBe(200);
    expect((await run(member, "list_orders", {})).isError).toBe(false);
    const removed = await run(s.token, "remove_member", { email: `gone-${name}@example.com` });
    expect(removed.isError, removed.text).toBe(false);
    for (const tool of ["list_orders", "get_sales_summary", "get_company_settings"]) {
      const reply = await run(member, tool, tool === "get_sales_summary" ? { group_by: "month" } : {});
      expect(reply.status, tool).toBe(403);
      expect(reply.body).not.toContain(s.mine);
    }
    expect((await rpc(member, "tools/list", {})).status).toBe(403);
  });
});

describe.each(SIDES)("a demoted admin, company %s", (name) => {
  it("keeps working for member tools and is refused, in the reply, by every admin tool", async () => {
    const s = sides()[name];
    const admin = await w.people.join(`demoted-${name}`, s.org, "admin");
    expect((await run(admin, "update_company_settings", { sales_threshold: 11 })).isError).toBe(false);
    await env.AUTH_DB.prepare("update member set role = 'member' where organizationId = ? and userId = ?").bind(s.org, `demoted-${name}`).run();
    expect((await rpc(admin, "tools/list", {})).status).toBe(200);
    expect((await run(admin, "list_orders", {})).isError).toBe(false);
    for (const [tool, args] of [["update_company_settings", { sales_threshold: 12 }], ["invite_member", { email: "new@example.com" }], ["remove_member", { email: "user-1@example.com" }]] as const) {
      const reply = await run(admin, tool, args);
      expect(reply.status, tool).toBe(200);
      expect(reply.isError, tool).toBe(true);
      expect(reply.text, tool).toContain("403 Forbidden");
    }
    expect(await count(s.owner, "select count(*)::int as n from public.company_settings where org_id = $1 and sales_threshold = 12", s.org)).toBe(0);
  });
});

describe("an enterprise company whose database binding is missing", () => {
  // D1 refuses an enterprise row with no binding at all, so the cases that remain are a name nothing is bound to, and the shared binding's own name.
  it("D1 itself refuses an enterprise row with no binding", async () => {
    await w.people.join("user-9", "org-nobinding", "admin");
    await expect(env.AUTH_DB.prepare("insert into tenants (org_id, tier, hyperdrive_binding) values ('org-nobinding', 'enterprise', null)").run()).rejects.toThrow();
  });
  it.each([
    ["org-unbound", "HYPERDRIVE_NOT_BOUND"],
    ["org-sharedname", "HYPERDRIVE"],
    ["org-other", "AUTH_DB"],
  ])("%s naming %s gets an error and never the shared database", async (org, binding) => {
    const token = await w.people.join(`user-${org}`, org, "admin");
    await env.AUTH_DB.prepare("insert into tenants (org_id, tier, hyperdrive_binding) values (?, 'enterprise', ?)").bind(org, binding).run();
    const before = await count(w.ownerShared, "select count(*)::int as n from public.orders");
    for (const [tool, args] of [["list_orders", {}], ["get_company_settings", {}], ["describe_schema", {}], ["create_order", { customer_email: "x@example.com", items: [{ product_name: "x", quantity: 1 }] }]] as const) {
      const reply = await run(token, tool, args);
      expect(reply.isError, tool).toBe(true);
      expect(reply.body, tool).not.toContain("ZZ");
    }
    expect(await count(w.ownerShared, "select count(*)::int as n from public.orders")).toBe(before);
    expect(() => routeTenant({ tier: "enterprise", hyperdriveBinding: binding }, env as never)).toThrow(TenantRoutingError);
  });
  it("a missing name in the context is refused too", () => {
    expect(() => routeTenant({ tier: "enterprise", hyperdriveBinding: null }, env as never)).toThrow(TenantRoutingError);
  });
});
