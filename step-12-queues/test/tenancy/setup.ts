// Two companies on two tiers: A on the shared test branch, B on the dedicated one. Everything here wipes both.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { rpc } from "../mcp-call";
import { signedInMember } from "../token";
import type { TenantContext } from "../../src/tenant";
import { TEST_MODEL, testVector } from "../../src/embedding";

export const A = "org-1";
export const B = "org-2";
export const ctxA: TenantContext = { orgId: A, userId: "user-1", role: "admin", tier: "shared", hyperdriveBinding: null, requestId: "t" };
export const ctxB: TenantContext = { orgId: B, userId: "user-2", role: "admin", tier: "enterprise", hyperdriveBinding: "HYPERDRIVE_ENTERPRISE", requestId: "t" };

type Bindings = { OWNER_URL: string; ENTERPRISE_OWNER_URL: string; SALES_SQL: string[]; CONNECTOR_PASSWORD: string; EXPECTED_DB_HOST: string; EXPECTED_DB_HOST_ENTERPRISE: string; TENANCY_PROBLEM: string };
export const bindings = env as unknown as Bindings;

const hostOf = (url: string) => new URL(url).hostname.replace("-pooler.", ".").split(".")[0];

/** Refuses unless both databases are the named test branches. Prints the hosts first. */
export function checkHosts() {
  if (bindings.TENANCY_PROBLEM) throw new Error(bindings.TENANCY_PROBLEM);
  const hosts = { shared: hostOf(bindings.OWNER_URL), enterprise: hostOf(bindings.ENTERPRISE_OWNER_URL) };
  console.log(`tenancy tests will WIPE shared=${hosts.shared} enterprise=${hosts.enterprise}`);
  if (!bindings.EXPECTED_DB_HOST || !bindings.EXPECTED_DB_HOST_ENTERPRISE) {
    throw new Error("Set EXPECTED_DB_HOST and EXPECTED_DB_HOST_ENTERPRISE to the two test branch hosts (they are wiped).");
  }
  if (hosts.shared !== bindings.EXPECTED_DB_HOST) throw new Error(`Shared test host ${hosts.shared} is not the expected ${bindings.EXPECTED_DB_HOST}.`);
  if (hosts.enterprise !== bindings.EXPECTED_DB_HOST_ENTERPRISE) throw new Error(`Enterprise test host ${hosts.enterprise} is not the expected ${bindings.EXPECTED_DB_HOST_ENTERPRISE}.`);
  if (hosts.shared === hosts.enterprise) throw new Error("The two test branches must differ.");
}

export async function connect(connectionString: string) {
  const db = new Client({ connectionString });
  db.on("error", (error) => console.log("test connection:", error.message));
  await db.connect();
  return db;
}

const MOVED = ["public.customers", "public.categories", "public.products", "public.orders", "public.order_items", "public.company_settings"];

/** Wipes one database, rebuilds it, and gives `org` the sample data with `marker` in every name a tool could show. */
async function rebuild(ownerUrl: string, org: string, marker: string, other: string, otherMarker: string, settings: string) {
  const db = await connect(ownerUrl);
  try {
    await db.query("drop schema if exists staging cascade; drop schema public cascade; create schema public");
    for (const sql of bindings.SALES_SQL) await db.query(sql);
    await db.query(`alter role stockroom_connector login password '${bindings.CONNECTOR_PASSWORD}'`);
    for (const table of MOVED) {
      const columns = (await db.query(`select * from ${table} limit 0`)).fields.map((f) => f.name).slice(1).join(", ");
      await db.query(`insert into ${table} (org_id, ${columns}) select '${org}', ${columns} from ${table} where org_id = 'demo'`);
    }
    await db.query(`update staging.flat_sales set org_id = '${org}'`);
    // Every company's text embeds to the same vector, so similarity cannot be what keeps them apart.
    const vector = `'${JSON.stringify(testVector("return rule"))}'::vector`;
    await db.query(`
      update public.customers set name = '${marker}' || name, city = '${marker}' || city where org_id = '${org}';
      update public.products set name = '${marker}' || name where org_id = '${org}';
      update public.categories set name = '${marker}' || name where org_id = '${org}';
      update public.products set description_embedding = ${vector}, description_embedding_model = '${TEST_MODEL}' where org_id = '${org}';
      update staging.flat_sales set customer_name = '${marker}' || customer_name, customer_city = '${marker}' || customer_city, product_name = '${marker}' || product_name where org_id = '${org}';
      ${settings}
      -- A decoy of the OTHER company on this database, so only row-level security stands between them.
      insert into public.customers values ('${other}', 777, '${otherMarker}decoy', 'decoy@${other}.example.com', '${otherMarker}city');
      insert into public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) values ('${other}', 'ZZZ', 1, 424242, 'decoy');
      -- Both companies share the import ID too.
      insert into public.imports (org_id, import_id, created_by, content_hash, total_rows) values
        ('${org}', '00000000-0000-4000-8000-000000000002', 'test', '${marker}hash', 1),
        ('${other}', '00000000-0000-4000-8000-000000000002', 'decoy', '${otherMarker}hash', 1);
      insert into public.import_rows (org_id, import_id, row_no, outcome, reason) values
        ('${org}', '00000000-0000-4000-8000-000000000002', 1, 'failed', '${marker}reason'),
        ('${other}', '00000000-0000-4000-8000-000000000002', 1, 'failed', '${otherMarker}reason');
      -- Both companies share the document ID, so only org_id and row-level security keep the passages apart.
      insert into public.policy_documents (org_id, document_id, name, added_by) values
        ('${org}', '00000000-0000-4000-8000-000000000001', '${marker}returns', 'test'),
        ('${other}', '00000000-0000-4000-8000-000000000001', '${otherMarker}decoy', 'decoy');
      insert into public.policy_passages values
        ('${org}', '00000000-0000-4000-8000-000000000001', 1, '${marker}return rule', ${vector}, '${TEST_MODEL}'),
        ('${other}', '00000000-0000-4000-8000-000000000001', 1, '${otherMarker}return rule', ${vector}, '${TEST_MODEL}');`);
  } finally {
    await db.end();
  }
}

/** Both databases, D1 with both companies and the tenants row, and a token for each company's admin. */
export async function twoTiers() {
  checkHosts();
  await rebuild(bindings.OWNER_URL, A, "ZZA-", B, "ZZB-", `update public.company_settings set currency = 'PKR', fiscal_year_start_month = 7, sales_threshold = 100000 where org_id = '${A}';`);
  await rebuild(bindings.ENTERPRISE_OWNER_URL, B, "ZZB-", A, "ZZA-", `update public.company_settings set currency = 'USD', fiscal_year_start_month = 1, sales_threshold = 555555 where org_id = '${B}';`);
  const people = await signedInMember(); // user-1, company A (shared: no tenants row), admin
  const tokenB = await people.join("user-2", B, "admin");
  await env.AUTH_DB.prepare("insert into tenants (org_id, tier, hyperdrive_binding) values (?, 'enterprise', 'HYPERDRIVE_ENTERPRISE')").bind(B).run();
  return { people, tokenA: await people.token(), tokenB, ownerShared: await connect(bindings.OWNER_URL), ownerEnterprise: await connect(bindings.ENTERPRISE_OWNER_URL) };
}

/** One tool call. Never throws on a refusal: the status and the error flag are the answer. */
export async function run(token: string, name: string, args: object = {}) {
  const response = await rpc(token, "tools/call", { name, arguments: args }, name);
  const body = await response.text();
  let result: { isError?: boolean; content?: { text: string }[]; structuredContent?: any } | undefined; // any: each tool has its own shape
  try {
    result = JSON.parse(body).result;
  } catch {}
  return { status: response.status, isError: result?.isError === true || response.status !== 200, text: result?.content?.[0]?.text ?? "", data: result?.structuredContent, body };
}
