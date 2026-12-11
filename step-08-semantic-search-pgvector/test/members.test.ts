import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { signedInMember } from "./token";

let token: string;
let people: Awaited<ReturnType<typeof signedInMember>>;
beforeAll(async () => {
  people = await signedInMember();
  token = await people.token();
});

type Members = { members: { name: string; email: string; role: string }[]; nextOffset?: number };
type ToolResult = {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: unknown;
};

function post(method: string, params: object, name?: string) {
  return exports.default!.fetch("http://localhost:8787/mcp", {
    method: "POST",
    headers: {
      // In-memory requests carry no Host, and the handler rejects that.
      Host: "localhost:8787",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(name ? { "Mcp-Name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

async function call(name: string, args: object): Promise<ToolResult> {
  const response = await post("tools/call", { name, arguments: args }, name);
  expect(response.status).toBe(200);
  return (await response.json<{ result: ToolResult }>()).result;
}

it("lists company members to admins only, and only their own company", async () => {
  const member = await people.join("user-4", "org-4");
  await people.join("user-5", "org-4", "admin");
  await people.join("user-6", "org-5", "admin");

  token = member;
  const refused = await call("list_company_members", {});
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("403 Forbidden");
  expect(JSON.stringify(refused)).not.toContain("@example.com");

  token = await people.token({ sub: "user-5", claims: { org_id: "org-4" } });
  const all = (await call("list_company_members", {})).structuredContent as unknown as Members;
  expect(all.members.map((m) => m.email).sort()).toEqual(["user-4@example.com", "user-5@example.com"]);
  const page = (await call("list_company_members", { limit: 1 })).structuredContent as unknown as Members;
  expect(page).toMatchObject({ nextOffset: 1, members: [expect.anything()] });

  // Demotion applies to the next call, with the same token.
  await env.AUTH_DB.prepare("update member set role = 'member' where id = 'org-4-user-5'").run();
  expect((await call("list_company_members", {})).isError).toBe(true);
});
