import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { BATCH_ROWS, HEADER, MAX_BYTES, MAX_ROWS, parseImport, type ImportRow } from "./import-csv";
import { databaseError, toolError } from "./replies";
import { envelopeOf, hasRole, type TenantContext, type TenantEnvelope } from "./tenant";
import { rateLimited } from "./user-state";

/** One queue message. The envelope says who and which company; role and tier are read again by the consumer. */
export type ImportMessage = { envelope: TenantEnvelope; importId: string; rows: ImportRow[] };

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function registerImportTools(server: McpServer, ctx: TenantContext) {
  const { orgId, userId } = ctx;
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import orders from CSV",
      description: `Admins and owners only. Queue many new orders from CSV text, one order per row. The first line must be ${HEADER.join()}; at most ${MAX_ROWS} rows and ${MAX_BYTES / 1000} KB; quote values that contain commas. Returns an import ID at once: the orders are NOT saved yet, so do not say they were created. The same rows sent again within 24 hours are refused. This writes data: confirm with the user first. For one order use create_order.`,
      inputSchema: z.strictObject({ csv: z.string().min(1).max(MAX_BYTES).describe("The whole CSV file as text, header line included.") }),
      outputSchema: z.object({ import_id: z.string(), total_rows: z.number().int() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ csv }) => {
      if (!hasRole(ctx, "admin", "owner")) {
        return toolError("403 Forbidden: only company admins can import orders, and your role does not allow it. Ask an admin of your company.");
      }
      const limited = await rateLimited(ctx, "bulk_import_orders");
      if (limited) return limited;
      const parsed = parseImport(csv);
      if ("problem" in parsed) return toolError(`${parsed.problem} Nothing was imported.`);
      const { rows } = parsed;

      const importId = crypto.randomUUID();
      let first: string | undefined;
      try {
        const hash = await sha256(JSON.stringify(rows));
        first = await forTenant(ctx, async (db) => {
          // Two identical calls at once must not both find nothing.
          await db.query("select pg_advisory_xact_lock(hashtext('import:' || $1))", [orgId]);
          const same = await db.query(
            `select import_id from public.imports
             where org_id = $1 and content_hash = $2 and status <> 'send_failed' and created_at > now() - interval '24 hours'
             order by created_at limit 1`,
            [orgId, hash],
          );
          if (same.rows[0]) return same.rows[0].import_id as string;
          await db.query("insert into public.imports (org_id, import_id, created_by, content_hash, total_rows) values ($1, $2, $3, $4, $5)", [orgId, importId, userId, hash, rows.length]);
          return undefined;
        });
      } catch (error) {
        return databaseError("bulk_import_orders", error, "The import could not be recorded, so nothing was queued. Wait a moment, then try again.");
      }
      if (first) return toolError(`Refused: these rows were already imported in the last 24 hours, as import ${first}. Nothing new was queued.`);

      try {
        const messages: { body: ImportMessage }[] = [];
        for (let i = 0; i < rows.length; i += BATCH_ROWS) messages.push({ body: { envelope: envelopeOf(ctx), importId, rows: rows.slice(i, i + BATCH_ROWS) } });
        await env.ORDER_IMPORTS.sendBatch(messages);
      } catch (error) {
        console.error("bulk_import_orders send failed:", (error as Error).name);
        // The consumer ignores a send_failed import, and the same CSV may be sent again.
        await forTenant(ctx, (db) => db.query("update public.imports set status = 'send_failed', reason = 'The rows could not be queued.' where org_id = $1 and import_id = $2", [orgId, importId])).catch((failed) =>
          databaseError("bulk_import_orders", failed),
        );
        return toolError("The rows could not be queued, so the import was cancelled. Wait a moment, then try again.");
      }

      const result = { import_id: importId, total_rows: rows.length };
      return { content: [{ type: "text", text: `Queued import ${importId} with ${rows.length} row(s). The orders are not saved yet.` }], structuredContent: result };
    },
  );
}
