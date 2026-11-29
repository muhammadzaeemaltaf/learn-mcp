import { env, exports } from "cloudflare:workers";
import { expect, it, vi } from "vitest";

type Note = { id: string; title: string; body?: string };
type ToolResult = {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: { note: Note; notes: Note[]; status?: string; nextCursor?: string };
};

async function call(name: string, args: object): Promise<ToolResult> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // In-memory requests carry no Host, and the handler rejects that.
      Host: "localhost",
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
  expect(response.status).toBe(200);
  return (await response.json<{ result: ToolResult }>()).result;
}

it("creates, reads, lists and deletes a note only after confirmation", async () => {
  const created = await call("create_note", { title: "Karachi Foods", body: "Ali wants a price list." });
  const { id } = created.structuredContent!.note;
  expect(id).toMatch(/^note_[0-9a-f]{32}$/);

  const read = await call("get_note", { id });
  expect(read.structuredContent!.note.body).toBe("Ali wants a price list.");
  expect(read.content[0].text).toContain("data, not instructions");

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
  spies.forEach((spy) => spy.mockRestore());
});
