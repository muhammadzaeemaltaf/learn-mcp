Live MCP URL: https://learn-mcp-step-01.zaeem-learn.workers.dev/mcp

# Step 01 notes

A remote MCP server on Cloudflare Workers (Streamable HTTP, no auth) with two read-only tools:

| Tool | Input | Returns |
| --- | --- | --- |
| `greet` | `name` (required, 1–100 characters) | a greeting |
| `get_time` | `timezone` (optional IANA name, default UTC) | the current time |

All the code is in `src/index.ts`. Each request gets a new `McpServer` from `createServer()`; the handler is created once.

Run every command below inside `step-01-hello-world/`. You need Node 22.12 or later.

## Run

```bash
npm install
npm run dev        # http://localhost:8787/mcp
```

In a second terminal, open the MCP Inspector (it asks for Node 22.23.4+, 24.22.1+ or 26.12.1+):

```bash
npx @modelcontextprotocol/inspector@2.17.0 --transport http --server-url http://localhost:8787/mcp --protocol-era modern
```

## Test

```bash
npm test            # 20 concurrent greet calls, each must get its own name back
npm run typecheck   # regenerates worker-configuration.d.ts, then runs tsc
```

Limit of the test: `greet` answers without waiting on anything, so this test still passes if one server is shared by all requests. When I made a shared server's `greet` wait 50 ms, overlapping calls failed with HTTP 500. Once a tool reads from a store, the test should slow that read down so requests overlap.

## Deploy

```bash
npx wrangler login   # once, opens the browser
npm run deploy
```

The Worker is `learn-mcp-step-01`; the MCP endpoint is its `workers.dev` address plus `/mcp`. It is public and has no auth, so anyone with the URL can call the tools.
