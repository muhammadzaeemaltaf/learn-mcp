// The limit through the real tools. No database: a refused call stops before one, and clear_draft needs none.
import { beforeAll, describe, expect, it } from "vitest";
import { WRITE_LIMIT } from "../src/user-state";
import { callTool, rpc } from "./mcp-call";
import { signedInMember } from "./token";

type Reply = { result: { isError?: boolean; content: { text: string }[] } };
type Listed = { result: { tools: { name: string; annotations: { readOnlyHint?: boolean } }[] } };

// Valid input for every write tool. A new write tool must be added here, and must check the limit.
const WRITES: Record<string, object> = {
  add_to_draft: { customer_email: "c@example.com", product_name: "Chair", quantity: 1 },
  clear_draft: {},
  submit_draft: {},
  bulk_import_orders: { csv: "customer_email,product_name,quantity\nc@example.com,Chair,1" },
  create_order: { customer_email: "c@example.com", items: [{ product_name: "Chair", quantity: 1 }] },
  update_company_settings: { currency: "PKR" },
  update_company_playbook: { monthly_sales_target: 1 },
  add_policy_document: { name: "returns", text: "Returns within seven days." },
  invite_member: { email: "new@example.com" },
  remove_member: { email: "old@example.com" },
};

let token: string;
let other: string;
const result = async (who: string, name: string, args: object) => (await (await callTool(who, name, args)).json<Reply>()).result;

beforeAll(async () => {
  const people = await signedInMember();
  token = await people.token();
  other = await people.join("user-2", "org-1", "admin");
});

describe("the write limit over MCP", () => {
  it("lists exactly these write tools", async () => {
    const { result } = await (await rpc(token, "tools/list", {})).json<Listed>();
    expect(result.tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name).sort()).toEqual(Object.keys(WRITES).sort());
  });

  it("lets exactly 20 of 30 simultaneous calls through", async () => {
    const replies = await Promise.all(Array.from({ length: 30 }, () => result(token, "clear_draft", {})));
    expect(replies.filter((r) => !r.isError)).toHaveLength(WRITE_LIMIT);
    const refused = replies.filter((r) => r.isError);
    expect(refused).toHaveLength(10);
    for (const r of refused) expect(r.content[0].text).toMatch(/Rate limit.*Wait \d+ seconds/);
  });

  it("then refuses every write tool", async () => {
    for (const [name, args] of Object.entries(WRITES)) {
      expect((await result(token, name, args)).content[0].text, name).toContain("Rate limit");
    }
  });

  it("leaves reads and other people alone", async () => {
    expect((await result(token, "view_draft", {})).isError).toBeFalsy();
    expect((await result(other, "clear_draft", {})).isError).toBeFalsy();
  });
});
