// Company A with the sample sales, then company B beside it, on the Neon test branch.
import { env, exports } from "cloudflare:workers";
import { Client } from "pg";
import { TEST_MODEL, testVector } from "../../src/embedding";
import { signedInMember } from "../token";

export const A = "org-1";
export const B = "org-2";

type Bindings = { OWNER_URL: string; SALES_SQL: string[]; CONNECTOR_PASSWORD: string };
export const bindings = env as unknown as Bindings;

export async function connect(connectionString: string) {
  const db = new Client({ connectionString });
  // pg's Workers socket reports its own closing as an error, which is unhandled without a listener.
  db.on("error", (error) => console.log("test connection:", error.message));
  await db.connect();
  return db;
}

export async function rawCall(token: string, name: string, args: object) {
  const response = await exports.default!.fetch("http://localhost:8787/mcp", {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const { result } = await response.json<{ result: { isError?: boolean; content: { text: string }[]; structuredContent?: any } }>(); // any: each tool has its own shape
  return result;
}

export async function call(token: string, name: string, args: object) {
  const result = await rawCall(token, name, args);
  if (result.isError) throw new Error(`${name}: ${result.content[0].text}`);
  return result.structuredContent;
}

const DOC = "00000000-0000-4000-8000-000000000001";
const vector = (text: string) => `'${JSON.stringify(testVector(text))}'::vector`;
const RULE = "Unopened items may be returned within seven days.";
const PRODUCT = "Long-grain rice for the pantry.";

// Company B reuses every one of A's IDs, so a join that forgets org_id matches B's rows too.
// Its amounts are huge and its dates are both older and newer than A's. One customer is B's alone.
const COMPANY_B = `
  insert into public.policy_documents (org_id, document_id, name, added_by) values ('${A}', '${DOC}', 'returns', 'test'), ('${B}', '${DOC}', 'LEAK returns', 'LEAK');
  insert into public.policy_passages values ('${A}', '${DOC}', 1, '${RULE}', ${vector(RULE)}, '${TEST_MODEL}'), ('${B}', '${DOC}', 1, 'LEAK rule. ${RULE}', ${vector(`LEAK rule. ${RULE}`)}, '${TEST_MODEL}');
  insert into public.customers select '${B}', customer_id, 'LEAK customer ' || customer_id, email, 'LEAK city' from public.customers where org_id = '${A}';
  insert into public.customers values ('${B}', 999, 'LEAK only B', 'only-b@leak.example.com', 'LEAK city');
  insert into public.categories select '${B}', category_id, 'LEAK category ' || category_id from public.categories where org_id = '${A}';
  insert into public.products select '${B}', product_id, category_id, 'LEAK product ' || product_id, price from public.products where org_id = '${A}';
  insert into public.orders select '${B}', order_id, customer_id, order_date + case when order_id % 2 = 0 then 900 else -900 end from public.orders where org_id = '${A}';
  insert into public.order_items select '${B}', order_id, line_no, product_id, quantity * 1000, unit_price from public.order_items where org_id = '${A}';
  insert into public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) values ('${B}', 'USD', 1, 999999999, 'LEAK');
  insert into staging.flat_sales select '${B}', order_no, line_no, order_date, 'LEAK ' || customer_name, customer_email, 'LEAK ' || customer_city,
    'LEAK ' || product_name, category, price, quantity from staging.flat_sales where org_id = '${A}';
  update public.products set description = '${PRODUCT}', description_embedding = ${vector(PRODUCT)}, description_embedding_model = '${TEST_MODEL}' where org_id = '${A}';
  update public.products set description = 'LEAK ${PRODUCT}', description_embedding = ${vector(PRODUCT)}, description_embedding_model = '${TEST_MODEL}' where org_id = '${B}';`;

/** Wipes and rebuilds the test branch. beforeB runs while A is still alone. */
export async function twoCompanies(beforeB: (tokenA: string) => Promise<void>) {
  const people = await signedInMember();
  const tokenA = await people.token();
  const tokenB = await people.join("user-2", B);

  const db = await connect(bindings.OWNER_URL);
  try {
    await db.query("drop schema if exists staging cascade; drop schema public cascade; create schema public");
    for (const sql of bindings.SALES_SQL) await db.query(sql);
    // The password is new on every run and only ever lives on the test branch.
    await db.query(`alter role stockroom_connector login password '${bindings.CONNECTOR_PASSWORD}'`);
    // Move the sample data to company A.
    for (const table of ["public.customers", "public.categories", "public.products", "public.orders", "public.order_items", "public.company_settings"]) {
      const columns = (await db.query(`select * from ${table} limit 0`)).fields.map((f) => f.name).slice(1).join(", ");
      await db.query(`insert into ${table} (org_id, ${columns}) select '${A}', ${columns} from ${table} where org_id = 'demo'`);
    }
    await db.query(`update staging.flat_sales set org_id = '${A}'`);
    await beforeB(tokenA);
    await db.query(COMPANY_B);
  } finally {
    await db.end();
  }
  return { tokenA, tokenB };
}
