/// <reference types="vite/client" />
// Widgets show text that users wrote, so it must never be parsed as HTML.
import { expect, it } from "vitest";
import { rpc } from "./mcp-call";
import { signedInMember } from "./token";

const sources = import.meta.glob<string>("../widgets/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });

it("no widget source writes raw HTML", () => {
  expect(Object.keys(sources).length).toBeGreaterThanOrEqual(4);
  for (const [file, code] of Object.entries(sources)) expect(code, file).not.toMatch(/innerHTML|dangerouslySetInnerHTML/);
});

const WIDGETS = [
  ["list_orders", "ui://stockroom/orders.html", "orders"],
  ["get_sales_summary", "ui://stockroom/chart.html", "chart"],
  ["open_order_form", "ui://stockroom/order-form.html", "order-form"],
];

it("each widget tool points at a screen the server serves, and no other URI reads anything", async () => {
  const token = await (await signedInMember()).join("u90", "o90", "member");
  const listed = await (await rpc(token, "tools/list", {})).json<{ result: { tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] } }>();
  const linked = Object.fromEntries(listed.result.tools.filter((t) => t._meta?.ui).map((t) => [t.name, t._meta!.ui!.resourceUri]));
  expect(linked).toEqual(Object.fromEntries(WIDGETS.map(([tool, uri]) => [tool, uri])));
  for (const [, uri, view] of WIDGETS) {
    const read = await (await rpc(token, "resources/read", { uri }, uri)).json<{ result: { contents: { mimeType: string; text: string }[] } }>();
    expect(read.result.contents[0].mimeType).toBe("text/html;profile=mcp-app");
    expect(read.result.contents[0].text).toContain(`data-view="${view}"`);
    expect(read.result.contents[0].text).not.toMatch(/<script[^>]+src=|<link[^>]+href=/);
  }
  const uri = "notes://org-2/1";
  const unknown = await (await rpc(token, "resources/read", { uri }, uri)).json<{ result?: unknown; error?: unknown }>();
  expect(unknown.result).toBeUndefined();
  expect(unknown.error).toBeDefined();
});
