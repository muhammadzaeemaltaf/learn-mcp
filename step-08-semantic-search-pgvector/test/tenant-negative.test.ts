import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { callTool, rpc } from "./mcp-call";
import { signedInMember } from "./token";

let people: Awaited<ReturnType<typeof signedInMember>>;
beforeAll(async () => {
  people = await signedInMember();
});

type ToolReply = { result: { isError?: boolean; content: { text: string }[] } };
const text = (reply: ToolReply) => reply.result.content.map((part) => part.text).join("\n");

it("refuses a removed member's token with a request-level 403 on the next call", async () => {
  const token = await people.join("user-10", "org-10", "admin");
  const before = await callTool(token, "list_company_members", {});
  expect(before.status).toBe(200);
  expect((await before.json<ToolReply>()).result.isError).toBeUndefined();

  await env.AUTH_DB.prepare("delete from member where userId = ? and organizationId = ?").bind("user-10", "org-10").run();

  const after = await callTool(token, "list_company_members", {});
  expect(after.status).toBe(403);
  // Every tool is behind the same check, not only the admin one.
  expect((await rpc(token, "tools/list", {})).status).toBe(403);
});

it("keeps a demoted admin's token working for member tools, and refuses the admin tool inside the reply", async () => {
  const token = await people.join("user-11", "org-11", "admin");
  const admin = await callTool(token, "list_company_members", {});
  expect(admin.status).toBe(200);
  expect((await admin.json<ToolReply>()).result.isError).toBeUndefined();

  await env.AUTH_DB.prepare("update member set role = 'member' where userId = ? and organizationId = ?").bind("user-11", "org-11").run();

  // Still a member: the request is let in.
  const list = await rpc(token, "tools/list", {});
  expect(list.status).toBe(200);
  // A member-level tool gets past the sign-in check and reaches the database layer
  // (this project has no database, so the read fails there, not on permission).
  const member = await callTool(token, "describe_schema", {});
  expect(member.status).toBe(200);
  expect(text(await member.json<ToolReply>())).not.toContain("only company admins");

  // The admin tool is a clear permission error in a normal reply, not a 403 on the request.
  const denied = await callTool(token, "list_company_members", {});
  expect(denied.status).toBe(200);
  const reply = await denied.json<ToolReply>();
  expect(reply.result.isError).toBe(true);
  expect(text(reply)).toContain("403 Forbidden: only company admins can list members");
}, 30_000);

it("refuses a tool argument that names a company or a person, and shows nothing of that company", async () => {
  const token = await people.join("user-12", "org-12", "admin");
  await people.join("user-13", "org-13", "admin");

  const stray = await callTool(token, "list_company_members", { org_id: "org-13", user_id: "user-13" });
  expect(stray.status).toBe(200);
  const reply = await stray.json<ToolReply>();
  expect(reply.result.isError).toBe(true);
  expect(text(reply)).toContain('Unrecognized keys: "org_id", "user_id"');
  expect(text(reply)).not.toContain("user-13");

  // Tools that would reach the database refuse before they get there.
  for (const [name, args] of [["describe_schema", { org_id: "org-13" }], ["list_orders", { orgId: "org-13" }]] as const) {
    const response = await callTool(token, name, args);
    expect(response.status).toBe(200);
    const result = await response.json<ToolReply>();
    expect(result.result.isError).toBe(true);
    expect(text(result)).toContain("Unrecognized key");
  }

  // Without the stray argument, the caller sees their own company only.
  const own = text(await (await callTool(token, "list_company_members", {})).json<ToolReply>());
  expect(own).toContain("user-12@example.com");
  expect(own).not.toContain("user-13");
});

it("offers no tool that takes a company or a person, and every input rejects unknown keys", async () => {
  const token = await people.join("user-14", "org-14", "member");
  const response = await rpc(token, "tools/list", {});
  expect(response.status).toBe(200);
  const { result } = await response.json<{ result: { tools: { name: string; inputSchema: { additionalProperties?: boolean; properties?: Record<string, unknown> } }[] } }>();
  expect(result.tools.length).toBeGreaterThanOrEqual(7);
  for (const tool of result.tools) {
    expect(tool.inputSchema.additionalProperties, `${tool.name} must reject unknown keys`).toBe(false);
    for (const property of Object.keys(tool.inputSchema.properties ?? {})) {
      expect(property, `${tool.name} takes ${property}`).not.toMatch(/org|user|company|tenant/i);
    }
  }
});
