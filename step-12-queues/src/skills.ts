// Skills over MCP. The SDK answers skills/list, skills/get and resources/read; this file decides what each caller sees.
// Built per request, so it closes over that request's company and no URI ever has to name one.
import type { McpServer } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { z } from "zod";
import monthlySalesReview from "../skills/monthly-sales-review/SKILL.md?raw";
import { loadPlaybook, Playbook, renderPlaybook, savePlaybook } from "./playbook";
import { databaseError, toolError, untrusted } from "./replies";
import { hasRole, type TenantContext } from "./tenant";
import { rateLimited } from "./user-state";

const SHARED = "monthly-sales-review";
const COMPANY = "company-playbook";
const uriOf = (name: string) => `skill://${name}/SKILL.md`;

export function registerSkills(server: McpServer, ctx: TenantContext) {
  /** The SKILL.md this caller gets at a URI, or undefined. A company with no playbook has no playbook skill. */
  async function file(uri: string) {
    if (uri === uriOf(SHARED)) return { name: SHARED, text: monthlySalesReview };
    if (uri !== uriOf(COMPANY)) return undefined;
    const saved = await loadPlaybook(ctx);
    return saved ? { name: COMPANY, text: renderPlaybook(saved.playbook, saved.currency) } : undefined;
  }
  const entry = (found: { name: string; text: string }) => skillEntry(found.name, { "SKILL.md": found.text });

  new SkillsExtension({
    // Both lists and files depend on who is asking, so no shared cache may keep them.
    cacheHint: { ttlMs: 0, cacheScope: "private" },
    source: {
      list: async () => {
        const found = await Promise.all([file(uriOf(SHARED)), file(uriOf(COMPANY))]);
        return { skills: await Promise.all(found.filter((f) => f !== undefined).map(entry)) };
      },
      get: async (uri) => {
        const found = await file(uri);
        return found && entry(found);
      },
      read: async (uri) => {
        const found = await file(uri);
        return found && { text: found.text, mimeType: "text/markdown" };
      },
    },
  }).attach(server);

  server.registerTool(
    "update_company_playbook",
    {
      title: "Update company playbook",
      description:
        "Admins only. Set your company's playbook, which its company-playbook skill shows to everyone in your company: the monthly sales target, product terms and sign-off steps (each at most 10 lines of 200 characters). The first time, give all three; after that, any of them. A list you give replaces the whole old list: confirm the new lines with the user first. Members get a 403 error.",
      inputSchema: Playbook.partial(),
      outputSchema: z.object({ playbook: Playbook }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (change) => {
      const limited = await rateLimited(ctx, "update_company_playbook");
      if (limited) return limited;
      if (!hasRole(ctx, "admin", "owner")) return toolError("403 Forbidden: only company admins can change the playbook, and your role does not allow it. Ask an admin of your company.");
      if (Object.keys(change).length === 0) return toolError("Give at least one field to change: monthly_sales_target, product_terms or signoff_steps.");
      try {
        const saved = await savePlaybook(ctx, change);
        if (!saved.ok) return toolError(`This company has no playbook yet, so give all three. Still missing: ${saved.missing.join(", ")}.`);
        const result = { playbook: saved.playbook };
        return { content: [{ type: "text" as const, text: untrusted("Playbook saved.", result, "playbook lines") }], structuredContent: result };
      } catch (error) {
        return databaseError("update_company_playbook", error, "The playbook could not be saved. Wait a moment, then try again.");
      }
    },
  );
}
