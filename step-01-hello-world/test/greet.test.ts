import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

type GreetReply = {
  id: number;
  result: { structuredContent: { greeting: string } };
};

async function greet(id: number, name: string) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // In-memory requests carry no Host, and the handler rejects that.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  expect(response.status).toBe(200);
  return response.json<GreetReply>();
}

// shortcut: greet never waits, so this misses a shared server; slow a store read here once a tool has one.
it("answers 20 concurrent greet calls with each caller's own name", async () => {
  const names = Array.from({ length: 20 }, (_, i) => `Person-${i}`);

  const replies = await Promise.all(names.map((name, i) => greet(i, name)));

  replies.forEach((reply, i) => {
    expect(reply.id).toBe(i);
    // Exact match: "Person-1" must not pass for "Person-11".
    expect(reply.result.structuredContent.greeting).toBe(
      `Hello, ${names[i]}! Great to have you here.`,
    );
  });
});
