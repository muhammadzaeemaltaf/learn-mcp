// The MCP Apps screens. A widget holds no company data: it gets that from tool results, per user.
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import html from "../widgets/dist/widget.html?raw";

export const ORDERS_WIDGET = "ui://stockroom/orders.html";

export function registerWidgets(server: McpServer) {
  registerAppResource(server, "Orders table", ORDERS_WIDGET, { description: "A table of the orders list_orders returns." }, async () => ({
    contents: [{ uri: ORDERS_WIDGET, mimeType: RESOURCE_MIME_TYPE, text: html.replace('data-view="__VIEW__"', 'data-view="orders"') }],
  }));
}
