// bulk_import_orders against the test branch. The queue send is replaced, so the messages can be read.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ImportMessage } from "../../src/import-tools";
import { A, B, bindings, call, connect, rawCall, twoCompanies } from "./setup";

let tokenA: string;
let tokenB: string;
let owner: Client;
const sent: ImportMessage[] = [];
const send = vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
  for (const { body } of messages) sent.push(body as ImportMessage);
  return undefined as never;
});

const csv = (n: number, product = "Tea") => ["customer_email,product_name,quantity", ...Array.from({ length: n }, (_, i) => `c${i}@example.com,${product},1`)].join("\n");
const imports = async (org: string) => (await owner.query("select import_id, total_rows, status from public.imports where org_id = $1", [org])).rows;

beforeAll(async () => {
  ({ tokenA, tokenB } = await twoCompanies(async () => {}));
  owner = await connect(bindings.OWNER_URL);
}, 180_000);
afterAll(async () => {
  await owner?.end();
});

// twoCompanies joins company B's person as a member.
const promoteB = () => env.AUTH_DB.prepare("update member set role = 'admin' where userId = 'user-2'").run();

describe("bulk_import_orders", () => {
  it("refuses a member, and records and sends nothing", async () => {
    expect((await rawCall(tokenB, "bulk_import_orders", { csv: csv(1, "Oil") })).content[0].text).toContain("403");
    expect(sent).toHaveLength(0);
    expect(await imports(B)).toEqual([]);
    await promoteB();
  });

  it("records the import and sends 50 rows a message, each with the tenant envelope", async () => {
    const result = await call(tokenA, "bulk_import_orders", { csv: csv(120) });
    expect(sent.map((m) => m.rows.length)).toEqual([50, 50, 20]);
    for (const m of sent) expect(m).toMatchObject({ envelope: { orgId: A, userId: "user-1" }, importId: result.import_id });
    expect(await imports(A)).toEqual([{ import_id: result.import_id, total_rows: 120, status: "queued" }]);
  });

  it("refuses the same rows again and names the first import, but not for another company", async () => {
    const [first] = await imports(A);
    sent.length = 0;
    const again = await rawCall(tokenA, "bulk_import_orders", { csv: `${csv(120)}\n` });
    expect(again.content[0].text).toContain(first.import_id);
    expect(sent).toHaveLength(0);
    const other = await call(tokenB, "bulk_import_orders", { csv: csv(120) });
    expect(sent[0].envelope.orgId).toBe(B);
    expect(other.import_id).not.toBe(first.import_id);
  });

  it("marks an import whose send failed, and lets the same rows be sent again", async () => {
    send.mockRejectedValueOnce(new Error("queue down"));
    expect((await rawCall(tokenA, "bulk_import_orders", { csv: csv(2, "Rice") })).isError).toBe(true);
    await call(tokenA, "bulk_import_orders", { csv: csv(2, "Rice") });
    expect((await imports(A)).filter((r) => r.total_rows === 2).map((r) => r.status).sort()).toEqual(["queued", "send_failed"]);
  });
});
