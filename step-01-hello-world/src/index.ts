import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Runs on every request, so no two requests ever share a server.
function createServer() {
  const server = new McpServer({ name: "stockroom-hello", version: "0.1.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for a person. Use when the user asks to greet or welcome someone by name.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("Name of the person to greet, for example 'Amina'."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Great to have you here.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in a given time zone. Use for any question about what time or date it is now. Defaults to UTC, so pass the user's time zone if you know it.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "IANA time zone name, for example 'Asia/Karachi' or 'America/New_York'. Omit for UTC.",
          ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone = "UTC" }) => {
      let formatter: Intl.DateTimeFormat;
      try {
        formatter = new Intl.DateTimeFormat("en-US", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        });
      } catch {
        // The constructor throws on unknown zones; tell the model how to retry.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone "${timezone}". Use an IANA name such as "Asia/Karachi" or "Europe/London", or omit it for UTC.`,
            },
          ],
        };
      }

      const now = new Date();
      const result = {
        iso: now.toISOString(), // always UTC
        local: formatter.format(now),
        timezone,
      };
      return {
        content: [{ type: "text", text: `${result.local} (${timezone})` }],
        structuredContent: result,
      };
    },
  );

  return server;
}

// Created once; serves /mcp by default. Keep request data out of module scope.
const handler = createMcpHandler(createServer);

export default {
  // Wrapped in an object: Wrangler would treat a bare function export as a class.
  fetch: (request, env, ctx) => handler(request, env, ctx),
} satisfies ExportedHandler<Env>;
