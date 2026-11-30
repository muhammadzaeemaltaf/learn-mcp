import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import worker from "../src/index";

type Note = { id: string; title: string; body?: string };
type ToolResult = {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: { note: Note; notes: Note[]; status?: string; nextCursor?: string };
};

type Send = (url: string, init: RequestInit) => Promise<Response>;
const viaRuntime: Send = (url, init) => exports.default.fetch(url, init);
// Calls the handler inside the test's own request context.
const direct: Send = async (url, init) => worker.fetch(new Request(url, init) as Request<unknown, IncomingRequestCfProperties>, env, createExecutionContext());

function post(method: string, params: object, name?: string, send = viaRuntime) {
  return send("http://localhost/mcp", {
    method: "POST",
    headers: {
      // In-memory requests carry no Host, and the handler rejects that.
      Host: "localhost",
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

async function call(name: string, args: object, send?: Send): Promise<ToolResult> {
  const response = await post("tools/call", { name, arguments: args }, name, send);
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

// shortcut: everything runs in one request context because the test runtime rejects cross-request stream writes; check delivery between real requests against `npm run dev`.
it("tells an open listen stream when the resource list changes, but not on a preview", async () => {
  const filter = { notifications: { resourcesListChanged: true } };
  const stream = await post("subscriptions/listen", filter, undefined, direct);
  const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
  const nextEvent = async () => new TextDecoder().decode((await reader.read()).value);
  expect(await nextEvent()).toContain("notifications/subscriptions/acknowledged");

  const { id } = (await call("create_note", { title: "t", body: "b" }, direct)).structuredContent!.note;
  expect(await nextEvent()).toContain("notifications/resources/list_changed");

  await call("delete_note", { id }, direct);
  const next = nextEvent();
  const quiet = new Promise((resolve) => setTimeout(resolve, 200, "quiet"));
  expect(await Promise.race([next, quiet])).toBe("quiet");

  await call("delete_note", { id, confirm: true }, direct);
  expect(await next).toContain("notifications/resources/list_changed");
  await reader.cancel();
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
