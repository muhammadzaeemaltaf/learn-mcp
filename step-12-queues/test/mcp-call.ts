import { exports } from "cloudflare:workers";

// One JSON-RPC call to /mcp with a bearer token, the way the other tests make them.
export function rpc(token: string, method: string, params: object, name?: string) {
  return exports.default!.fetch("http://localhost:8787/mcp", {
    method: "POST",
    headers: {
      Host: "localhost:8787", // in-memory requests carry no Host, and the handler rejects that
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

export const callTool = (token: string, name: string, args: object) => rpc(token, "tools/call", { name, arguments: args }, name);
