import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createAuth } from "./auth";
import { authenticate, type Identity } from "./mcp-auth";
import { hasRole } from "./tenant";
import { handlePage, PAGE_PATHS } from "./pages";
import { toolError, untrusted } from "./replies";
import { registerCompanyTools } from "./company-tools";
import { registerDraftTools } from "./draft-tools";
import { consumeImports } from "./import-consumer";
import { registerImportTools } from "./import-tools";
import { registerOrderTools } from "./order-tools";
import { registerSalesTools } from "./sales-tools";
import { registerSearchTools } from "./search-tools";
import { registerSkills } from "./skills";
import { registerWidgets } from "./widget-tools";

// The runtime finds a Durable Object class among the entrypoint's exports.
export { UserState } from "./user-state";

// Runs on every request, so no two requests ever share a server.
function createServer({ authInfo }: McpRequestContext) {
  // Set by authenticate() for this request only; tool handlers can close over it.
  const identity = authInfo?.extra as Identity | undefined;
  if (!identity) throw new Error("Refusing to serve a request with no verified identity.");

  const server = new McpServer(
    { name: "stockroom-sales", version: "0.9.0" },
    { capabilities: { tools: { listChanged: false }, resources: { listChanged: false } } },
  );

  registerSalesTools(server, identity);
  registerOrderTools(server, identity);
  registerDraftTools(server, identity);
  registerImportTools(server, identity);
  registerCompanyTools(server, identity);
  registerSearchTools(server, identity);
  registerWidgets(server, identity);
  registerSkills(server, identity);

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Admins only. List the people in the company you connected with, one page at a time: each member's name, email and role. Members get a 403 error. It cannot show another company, and does not add, remove or change anyone.",
      inputSchema: z.strictObject({
        limit: z.number().int().min(1).max(50).default(20).describe("Maximum members per page."),
        offset: z.number().int().min(0).max(100000).default(0).describe("nextOffset from the previous result. Omit for the first page."),
      }),
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })),
        nextOffset: z.number().int().optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ limit, offset }) => {
      if (!hasRole(identity, "admin", "owner")) {
        return toolError("403 Forbidden: only company admins can list members, and your role does not allow it. Ask an admin of your company.");
      }
      try {
        // One extra row shows whether another page exists.
        const { results } = await env.AUTH_DB.prepare(
          `select u.name, u.email, m.role from member m join user u on u.id = m.userId
           where m.organizationId = ? order by m.createdAt, m.id limit ? offset ?`,
        )
          .bind(identity.orgId, limit + 1, offset)
          .all<{ name: string; email: string; role: string }>();
        const result = { members: results.slice(0, limit), ...(results.length > limit ? { nextOffset: offset + limit } : {}) };
        return {
          content: [{ type: "text", text: untrusted(`${result.members.length} member(s).`, result, "names") }],
          structuredContent: result,
        };
      } catch (error) {
        console.error(error);
        return toolError("The member list could not be read. Wait a moment, then call list_company_members again.");
      }
    },
  );

  return server;
}

// Created once; serves /mcp by default. Keep request data out of module scope.
const handler = createMcpHandler(createServer);

// Deny by default: only what OAuth clients and Google's redirect need. Better
// Auth's other endpoints (invitations, roles, company and client management) stay
// unreachable. Our pages call the few they need from inside the Worker.
const PUBLIC_AUTH_PATHS = new Set(
  [
    "/oauth2/authorize",
    "/oauth2/token",
    "/oauth2/register",
    "/oauth2/revoke",
    "/oauth2/introspect",
    "/oauth2/userinfo",
    "/oauth2/end-session",
    "/jwks",
    "/callback/google",
    "/error",
    "/.well-known/openid-configuration",
  ].map((path) => `/api/auth${path}`),
);

export default {
  // Wrapped in an object: Wrangler would treat a bare function export as a class.
  fetch: async (request, env, ctx) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") {
      // A browser preflight carries no token.
      if (request.method === "OPTIONS") return handler(request, env, ctx);
      const caller = await authenticate(request);
      return caller instanceof Response ? caller : handler.fetch(request, { authInfo: caller });
    }
    if (PAGE_PATHS.has(pathname)) return handlePage(await createAuth(), request);
    // Better Auth serves its API and both discovery documents.
    if (PUBLIC_AUTH_PATHS.has(pathname) || pathname.startsWith("/.well-known/")) return (await createAuth()).handler(request);
    return new Response("Not Found", { status: 404 });
  },
  // Both import queues: the main one and its dead-letter queue.
  queue: consumeImports,
} satisfies ExportedHandler<Env>;
