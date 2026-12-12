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

it("list_orders points at a widget that the server serves", async () => {
  const token = await (await signedInMember()).join("u90", "o90", "member");
  const uri = "ui://stockroom/orders.html";
  const listed = await (await rpc(token, "tools/list", {})).json<{ result: { tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] } }>();
  expect(listed.result.tools.filter((t) => t._meta?.ui).map((t) => [t.name, t._meta!.ui!.resourceUri])).toEqual([["list_orders", uri]]);
  const read = await (await rpc(token, "resources/read", { uri }, uri)).json<{ result: { contents: { mimeType: string; text: string }[] } }>();
  expect(read.result.contents[0].mimeType).toBe("text/html;profile=mcp-app");
  expect(read.result.contents[0].text).toContain('data-view="orders"');
  expect(read.result.contents[0].text).not.toMatch(/<script[^>]+src=|<link[^>]+href=/);
});
