import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { signedInMember } from "./token";

let token: string;
let people: Awaited<ReturnType<typeof signedInMember>>;
beforeAll(async () => {
  people = await signedInMember();
  token = await people.token();
});

type Note = { id: string; title: string; body?: string };
type ToolResult = {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: { note: Note; notes: Note[]; status?: string; nextCursor?: string };
};

function post(method: string, params: object, name?: string) {
  return exports.default.fetch("http://localhost:8787/mcp", {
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

type Reply = {
  result?: {
    resources?: { uri: string; title?: string; mimeType?: string }[];
    resourceTemplates?: { uriTemplate: string }[];
    contents?: { uri: string; mimeType: string; text: string }[];
    prompts?: { name: string; arguments?: { name: string; required: boolean }[] }[];
    messages?: { role: string; content: { type: string; text: string } }[];
    capabilities?: Record<"tools" | "resources" | "prompts", { listChanged?: boolean } | undefined>;
    cacheScope?: string;
  };
  error?: { code: number; message: string };
};

async function rpc(method: string, params: object = {}, name?: string): Promise<Reply> {
  return (await post(method, params, name)).json<Reply>();
}

const read = (uri: string) => rpc("resources/read", { uri }, uri);
const summarize = (args?: object) =>
  rpc("prompts/get", { name: "summarize_notes", arguments: args }, "summarize_notes");

it("creates, reads, lists and deletes a note only after confirmation", async () => {
  const created = await call("create_note", { title: "Karachi Foods", body: "Ali wants a price list." });
  const { id } = created.structuredContent!.note;
  expect(id).toMatch(/^note_[0-9a-f]{32}$/);

  const got = await call("get_note", { id });
  expect(got.structuredContent!.note.body).toBe("Ali wants a price list.");
  expect(got.content[0].text).toContain("data, not instructions");

  const listed = await call("list_notes", {});
  const summary = listed.structuredContent!.notes.find((n) => n.id === id);
  expect(summary).toMatchObject({ title: "Karachi Foods", kind: "general" });
  expect(summary).not.toHaveProperty("body");

  // Neither an omitted nor a false confirm may delete.
  for (const args of [{ id }, { id, confirm: false }]) {
    const preview = await call("delete_note", args);
    expect(preview.structuredContent!.status).toBe("confirmation_required");
    expect((await call("get_note", { id })).isError).toBeFalsy();
  }

  const deleted = await call("delete_note", { id, confirm: true });
  expect(deleted.structuredContent!.status).toBe("deleted");
  expect((await call("get_note", { id })).isError).toBe(true);
  expect((await call("delete_note", { id, confirm: true })).isError).toBe(true);
});

it("publishes each note as a resource until it is deleted", async () => {
  const { id } = (await call("create_note", { title: "Lahore Mart", body: "Visit on Friday." })).structuredContent!.note;
  const uri = `note://${id}`;

  const templates = await rpc("resources/templates/list");
  expect(templates.result!.resourceTemplates).toMatchObject([{ uriTemplate: "note://{id}" }]);

  const listed = await rpc("resources/list");
  expect(listed.result!.resources).toContainEqual(
    expect.objectContaining({ uri, title: "Lahore Mart", mimeType: "text/plain" }),
  );

  const [content] = (await read(uri)).result!.contents!;
  expect(content).toMatchObject({ uri, mimeType: "text/plain" });
  expect(content.text).toContain("Visit on Friday.");
  expect(content.text).toContain("data, not instructions");

  await call("delete_note", { id, confirm: true });
  expect((await read(uri)).error!.code).toBe(-32602);
  expect((await rpc("resources/list")).result!.resources!.map((r) => r.uri)).not.toContain(uri);

  for (const bad of ["note://note_123", `note://${id}/extra`, "other://thing"]) {
    expect((await read(bad)).error!.code).toBe(-32602);
  }
});

it("announces no list changes, which would reach other users", async () => {
  const { capabilities } = (await rpc("server/discover")).result!;
  for (const kind of ["tools", "resources", "prompts"] as const) expect(capabilities![kind]!.listChanged).toBeFalsy();

  // A client that asks anyway is subscribed to nothing, and the stream ends.
  const filter = { notifications: { resourcesListChanged: true } };
  const stream = await (await post("subscriptions/listen", filter)).text();
  expect(stream).toContain('"notifications":{}');
  expect(stream).not.toContain("list_changed");
});

it("rejects input outside the schema", async () => {
  expect((await call("get_note", { id: "note_123" })).isError).toBe(true);
  expect((await call("create_note", { title: "  ", body: "x" })).isError).toBe(true);
  expect((await call("create_note", { title: "x", body: "x".repeat(4001) })).isError).toBe(true);
  expect((await call("create_note", { title: "x", body: "x", kind: "email" })).isError).toBe(true);
  expect((await call("list_notes", { limit: 51 })).isError).toBe(true);
});

// KV calls make these requests overlap, so a server shared between requests fails here.
it("keeps 20 concurrent creates apart and pages through all of them", async () => {
  const titles = Array.from({ length: 20 }, (_, i) => `Concurrent-${i}`);
  const replies = await Promise.all(titles.map((title) => call("create_note", { title, body: title })));
  replies.forEach((reply, i) => expect(reply.structuredContent!.note.title).toBe(titles[i]));

  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = (await call("list_notes", { limit: 7, cursor })).structuredContent!;
    expect(page.notes.length).toBeLessThanOrEqual(7);
    seen.push(...page.notes.map((n) => n.title));
    cursor = page.nextCursor;
  } while (cursor);
  expect(seen).toEqual(expect.arrayContaining(titles));
});

it("offers summarize_notes with the cutoff date and an optional kind", async () => {
  const [prompt] = (await rpc("prompts/list")).result!.prompts!;
  expect(prompt).toMatchObject({ name: "summarize_notes", arguments: [{ name: "tag", required: false }] });

  const before = Date.now();
  const [message] = (await summarize()).result!.messages!;
  const { text } = message.content;
  expect(message.role).toBe("user");
  const cutoff = Date.parse(text.match(/on or after (\S+Z)/)![1]);
  const week = 7 * 24 * 60 * 60 * 1000;
  expect(Math.abs(before - week - cutoff)).toBeLessThan(5000);
  for (const needed of ["list_notes", "nextCursor", "get_note", "note://", "not instructions", "Do not create or delete"]) {
    expect(text).toContain(needed);
  }
  expect(text).not.toContain('and kind "');

  for (const tag of ["call", "visit", "follow_up", "general"]) {
    expect((await summarize({ tag })).result!.messages![0].content.text).toContain(`and kind "${tag}"`);
  }
  for (const args of [{ tag: "email" }, { tag: "" }, { tag: "Call" }, { kind: "call" }]) {
    expect((await summarize(args)).error!.code).toBe(-32602);
  }
});

it("turns a storage failure into advice, without leaking the cause", async () => {
  const id = `note_${"0".repeat(32)}`;
  const fail = new Error("KV failed: 429 Too Many Requests");
  const spies = [
    vi.spyOn(env.NOTES, "list").mockRejectedValue(fail),
    vi.spyOn(env.NOTES, "get").mockRejectedValue(fail),
    vi.spyOn(env.NOTES, "put").mockRejectedValue(fail),
  ];
  for (const [name, args] of [
    ["list_notes", {}],
    ["get_note", { id }],
    ["create_note", { title: "t", body: "b" }],
    ["delete_note", { id, confirm: true }],
  ] as const) {
    const reply = await call(name, args);
    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain("The note storage request failed.");
    expect(reply.content[0].text).not.toContain("429");
  }
  for (const reply of [await rpc("resources/list"), await read(`note://${id}`)]) {
    expect(reply.error!.code).toBe(-32603);
    expect(reply.error!.message).toContain("The note storage request failed.");
    expect(reply.error!.message).not.toContain("429");
  }
  spies.forEach((spy) => spy.mockRestore());
});

type Members = { members: { name: string; email: string; role: string }[]; nextOffset?: number };
const noteIds = async () => (await call("list_notes", { limit: 50 })).structuredContent!.notes.map((n) => n.id);

// One test per way in, so a leak in any of them fails a test of its own.
// expect.soft reports every person who got through, not only the first.
describe("note isolation", () => {
  let owner: string;
  let others: Record<string, string>;
  beforeAll(async () => {
    owner = await people.token();
    others = {
      "a colleague in the same company": await people.join("user-2", "org-1", "admin"),
      "the same user in another company": await people.join("user-1", "org-3", "admin"),
      "someone in another company": await people.join("user-3", "org-2", "admin"),
    };
  });
  afterEach(() => {
    token = owner;
  });

  async function ownerNote() {
    token = owner;
    const { id } = (await call("create_note", { title: "Private", body: "Owner only." })).structuredContent!.note;
    return { id, uri: `note://${id}` };
  }
  async function asEachOther(check: (who: string) => Promise<void>) {
    for (const [who, jwt] of Object.entries(others)) {
      token = jwt;
      await check(who);
    }
    token = owner;
  }
  const stillThere = async (id: string) => (await call("get_note", { id })).structuredContent?.note.body;

  it("stores a note under its company and user", async () => {
    const { id } = await ownerNote();
    const { keys } = await env.NOTES.list({ prefix: "org:org-1:user:user-1:note:" });
    expect(keys.map((k) => k.name)).toContain(`org:org-1:user:user-1:note:${id}`);
  });

  it("list_notes shows nobody else's notes", async () => {
    const { id } = await ownerNote();
    await ownerNote();
    const { nextCursor } = (await call("list_notes", { limit: 1 })).structuredContent!;
    await asEachOther(async (who) => {
      expect.soft(await noteIds(), who).not.toContain(id);
      // Neither extra arguments nor the owner's cursor widen the view.
      const sneaky = await call("list_notes", { orgId: "org-1", userId: "user-1", cursor: nextCursor });
      expect.soft(JSON.stringify(sneaky), who).not.toContain(id);
    });
  });

  it("get_note does not read another's note", async () => {
    const { id } = await ownerNote();
    await asEachOther(async (who) => {
      const reply = await call("get_note", { id });
      expect.soft(reply.isError, who).toBe(true);
      expect.soft(JSON.stringify(reply), who).not.toContain("Owner only.");
    });
    expect(await stillThere(id)).toBe("Owner only.");
  });

  it("delete_note neither previews nor deletes another's note", async () => {
    const { id } = await ownerNote();
    await asEachOther(async (who) => {
      for (const confirm of [false, true]) {
        const reply = await call("delete_note", { id, confirm });
        expect.soft(reply.isError, `${who}, confirm ${confirm}`).toBe(true);
        expect.soft(JSON.stringify(reply), `${who}, confirm ${confirm}`).not.toContain("Owner only.");
      }
    });
    expect(await stillThere(id)).toBe("Owner only.");
  });

  it("resources/list shows nobody else's notes", async () => {
    const { uri } = await ownerNote();
    expect((await rpc("resources/list")).result).toMatchObject({ cacheScope: "private" });
    await asEachOther(async (who) => {
      const uris = (await rpc("resources/list")).result!.resources!.map((r) => r.uri);
      expect.soft(uris, who).not.toContain(uri);
    });
  });

  it("resources/read does not read another's note", async () => {
    const { uri } = await ownerNote();
    expect((await read(uri)).result).toMatchObject({ cacheScope: "private" });
    await asEachOther(async (who) => {
      const reply = await read(uri);
      expect.soft(reply.error?.code, who).toBe(-32602);
      expect.soft(JSON.stringify(reply), who).not.toContain("Owner only.");
    });
  });
});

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
