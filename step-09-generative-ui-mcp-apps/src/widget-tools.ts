// The MCP Apps screens. A widget holds no company data: it gets that from tool results, per user.
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import html from "../widgets/dist/widget.html?raw";
import { forTenant } from "./db";
import { databaseError, untrusted } from "./replies";
import type { TenantContext } from "./tenant";

export const ORDERS_WIDGET = "ui://stockroom/orders.html";
export const CHART_WIDGET = "ui://stockroom/chart.html";
export const ORDER_FORM_WIDGET = "ui://stockroom/order-form.html";

const WIDGETS = [
  { uri: ORDERS_WIDGET, view: "orders", name: "Orders table", description: "A table of the orders list_orders returns." },
  { uri: CHART_WIDGET, view: "chart", name: "Sales chart", description: "A chart of the totals get_sales_summary returns." },
  { uri: ORDER_FORM_WIDGET, view: "order-form", name: "Order form", description: "A form that creates an order with create_order." },
];

// shortcut: the form lists at most this many of each; add a search box when a company has more.
const CHOICES = 200;

/** orgId comes from the verified token. open_order_form takes no input at all. */
export function registerWidgets(server: McpServer, ctx: TenantContext) {
  for (const { uri, view, name, description } of WIDGETS) {
    registerAppResource(server, name, uri, { description }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html.replace('data-view="__VIEW__"', `data-view="${view}"`) }],
    }));
  }

  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      description:
        "Show a form where the user picks a customer, products and quantities and places a new order themselves. Use it when the user wants to order but has not given those details; if they have, use create_order. It writes nothing. It returns your company's name, customers and products with prices.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        company: z.string(),
        customers: z.array(z.object({ name: z.string(), email: z.string() })),
        products: z.array(z.object({ name: z.string(), price_pkr: z.number() })),
        capped: z.boolean(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: ORDER_FORM_WIDGET } },
    },
    async () => {
      try {
        const company = await env.AUTH_DB.prepare("select name from organization where id = ?").bind(ctx.orgId).first<{ name: string }>();
        const { customers, products } = await forTenant(ctx, async (db) => ({
          customers: (await db.query("select c.name, c.email from public.customers c where c.org_id = $1 order by 1, 2 limit $2", [ctx.orgId, CHOICES + 1])).rows,
          products: (await db.query("select p.name, p.price as price_pkr from public.products p where p.org_id = $1 order by 1 limit $2", [ctx.orgId, CHOICES + 1])).rows,
        }));
        const result = {
          company: company?.name ?? "your company",
          customers: customers.slice(0, CHOICES),
          products: products.slice(0, CHOICES),
          capped: customers.length > CHOICES || products.length > CHOICES,
        };
        const text = `Order form ready: ${result.customers.length} customer(s) and ${result.products.length} product(s). No order has been created.`;
        return { content: [{ type: "text", text: untrusted(text, result, "names") }], structuredContent: result };
      } catch (error) {
        return databaseError("open_order_form", error);
      }
    },
  );
}
