// A company's life: who is in it, what its settings are, and who may join or leave.
// No tool here takes a company, a user or a tier as input. Every query uses ctx, which comes from the verified token.
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { getOrgAdapter } from "better-auth/plugins/organization";
import { z } from "zod";
import { createAuth } from "./auth";
import { companiesOf, ORGANIZATION_OPTIONS } from "./auth-options";
import { removalBlocked } from "./members";
import { databaseError, toolError, untrusted } from "./replies";
import { cachedSettings, clearSettings, loadSettings, saveSettings, Settings, SettingsChange } from "./settings";
import { hasRole, type TenantContext } from "./tenant";
import { rateLimited } from "./user-state";

const adminOnly = (what: string) =>
  toolError(`403 Forbidden: only company admins can ${what}, and your role does not allow it. Ask an admin of your company.`);

const reply = (summary: string, data: object) => ({ content: [{ type: "text" as const, text: summary }], structuredContent: data });

async function orgAdapter() {
  const auth = await createAuth();
  // The plugin context is the same object the plugin passes to its own adapter; only the exported type differs.
  return getOrgAdapter((await auth.$context) as unknown as Parameters<typeof getOrgAdapter>[0], ORGANIZATION_OPTIONS);
}

export function registerCompanyTools(server: McpServer, ctx: TenantContext) {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List every company you belong to, your role in each, and which one this connection is working in. A connection works in one company for its whole life, and no tool can change it: to work in another company, disconnect and connect again, choosing that company.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })), switchHint: z.string() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const companies = (await companiesOf(env.AUTH_DB, ctx.userId)).map((c) => ({ name: c.name, role: c.role, current: c.id === ctx.orgId }));
        const result = { companies, switchHint: "To work in another company, disconnect this connector and connect again, then choose that company." };
        return reply(untrusted(`${companies.length} company(ies). ${result.switchHint}`, result, "company names"), result);
      } catch (error) {
        console.error(error);
        return toolError("Your companies could not be read. Wait a moment, then call list_my_companies again.");
      }
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description: "Show your company's settings: currency, the month its fiscal year starts (1 to 12) and its sales threshold. Settings may be up to a minute old.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ settings: Settings }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const settings = await cachedSettings(env.SETTINGS_KV, ctx, () => loadSettings(ctx));
        if (!settings) {
          return toolError("This company has no settings yet. An admin can set currency, fiscal_year_start_month and sales_threshold with update_company_settings.");
        }
        return reply(`Currency ${settings.currency}, fiscal year starts in month ${settings.fiscal_year_start_month}, sales threshold ${settings.sales_threshold}.`, { settings });
      } catch (error) {
        return databaseError("get_company_settings", error, "The settings could not be read. Wait a moment, then try again.");
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Admins only. Change your company's currency (three capital letters), fiscal year start month (1 to 12) or sales threshold. The first time, give all three; after that, any of them. Members get a 403 error.",
      inputSchema: SettingsChange,
      outputSchema: z.object({ settings: Settings }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (change) => {
      const limited = await rateLimited(ctx, "update_company_settings");
      if (limited) return limited;
      if (!hasRole(ctx, "admin", "owner")) return adminOnly("change settings");
      if (Object.keys(change).length === 0) return toolError("Give at least one setting to change: currency, fiscal_year_start_month or sales_threshold.");
      try {
        const saved = await saveSettings(ctx, change);
        if (!saved.ok) return toolError(`This company has no settings yet, so give all three. Still missing: ${saved.missing.join(", ")}.`);
        // After the commit, so a reader cannot cache the old row again before the new one exists.
        await clearSettings(env.SETTINGS_KV, ctx);
        return reply("Settings saved.", { settings: saved.settings });
      } catch (error) {
        return databaseError("update_company_settings", error, "The settings could not be saved. Wait a moment, then try again.");
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Admins only. Invite someone to your company by email, as a member or an admin. The server sends no email: give the returned link to the person yourself. They must sign in with a Google account whose verified email is exactly the one you entered. Members get a 403 error.",
      inputSchema: z.strictObject({
        email: z.email().max(254).describe("The person's email address."),
        role: z.enum(["member", "admin"]).default("member").describe("What the person may do in your company."),
      }),
      outputSchema: z.object({ invitation: z.object({ email: z.string(), role: z.string(), status: z.string(), accept_link: z.string() }) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ email, role }) => {
      const limited = await rateLimited(ctx, "invite_member");
      if (limited) return limited;
      if (!hasRole(ctx, "admin", "owner")) return adminOnly("invite members");
      const address = email.trim().toLowerCase();
      try {
        const already = await env.AUTH_DB.prepare("select 1 as found from member m join user u on u.id = m.userId where m.organizationId = ? and lower(u.email) = ?")
          .bind(ctx.orgId, address)
          .first();
        if (already) return toolError("That person is already a member of your company.");
        const adapter = await orgAdapter();
        // Asking twice for the same person gives back the same open invitation.
        const open = (await adapter.findPendingInvitation({ email: address, organizationId: ctx.orgId }))[0];
        const invitation = open ?? (await adapter.createInvitation({ invitation: { email: address, role, organizationId: ctx.orgId, teamIds: [] }, user: { id: ctx.userId } as never }));
        const result = {
          invitation: { email: address, role: String(invitation.role), status: String(invitation.status), accept_link: `${env.BETTER_AUTH_URL}/accept-invitation?invitation=${invitation.id}` },
        };
        return reply(`Invitation ready. Send ${address} this link; it works only for a Google account with that verified email: ${result.invitation.accept_link}`, result);
      } catch (error) {
        console.error("invite_member failed:", (error as { name?: string }).name);
        return toolError("The invitation could not be created. Wait a moment, then try again.");
      }
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Admins only. Remove a person from your company, found by their email. They lose access on their next call, and their saved sign-ins for this company are deleted. You cannot remove yourself or the company's only admin. This cannot be undone except by inviting them again: confirm with the user before calling it. Members get a 403 error.",
      inputSchema: z.strictObject({ email: z.email().max(254).describe("The member's email address.") }),
      outputSchema: z.object({ removed: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email }) => {
      const limited = await rateLimited(ctx, "remove_member");
      if (limited) return limited;
      if (!hasRole(ctx, "admin", "owner")) return adminOnly("remove members");
      const address = email.trim().toLowerCase();
      try {
        const { results } = await env.AUTH_DB.prepare("select m.id as memberId, m.userId, m.role, u.email from member m join user u on u.id = m.userId where m.organizationId = ?")
          .bind(ctx.orgId)
          .all<{ memberId: string; userId: string; role: string; email: string }>();
        // The same answer whether the person is unknown or belongs only to another company.
        const target = results.find((member) => member.email.toLowerCase() === address);
        if (!target) return toolError("No member of your company has that email.");
        const blocked = removalBlocked(ctx, target, results);
        if (blocked) return toolError(blocked);
        const adapter = await orgAdapter();
        await adapter.deleteMember({ memberId: target.memberId, organizationId: ctx.orgId, userId: target.userId });
        // A refused refresh leaves the saved token in place, so delete this company's tokens and consent for that person.
        await env.AUTH_DB.batch(
          ["oauthRefreshToken", "oauthAccessToken", "oauthConsent"].map((table) =>
            env.AUTH_DB.prepare(`delete from ${table} where userId = ? and referenceId = ?`).bind(target.userId, ctx.orgId),
          ),
        );
        return reply(`${address} was removed and loses access on their next call.`, { removed: address });
      } catch (error) {
        console.error("remove_member failed:", (error as { name?: string }).name);
        return toolError("The member could not be removed. Wait a moment, then try again.");
      }
    },
  );
}
