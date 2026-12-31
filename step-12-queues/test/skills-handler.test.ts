// Proves that agents' createMcpHandler carries the Skills extension's methods. No sign-in and no database.
import { McpServer } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { expect, it } from "vitest";

const uri = "skill://probe/SKILL.md";
const text = "---\nname: probe\ndescription: A probe.\n---\nProbe body.\n";

const handler = createMcpHandler(() => {
	const server = new McpServer({ name: "probe", version: "1.0.0" }, { capabilities: { resources: { listChanged: false } } });
	new SkillsExtension({
		source: {
			list: async () => ({ skills: [await skillEntry("probe", { "SKILL.md": text })] }),
			get: async (asked) => (asked === uri ? skillEntry("probe", { "SKILL.md": text }) : undefined),
			read: async (asked) => (asked === uri ? { text, mimeType: "text/markdown" } : undefined),
		},
	}).attach(server);
	return server;
});

async function call(method: string, params: object = {}, name?: string) {
	const request = new Request("http://localhost:8787/mcp", {
		method: "POST",
		headers: {
			Host: "localhost:8787",
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			"MCP-Protocol-Version": "2026-07-28",
			"Mcp-Method": method,
			...(name ? { "Mcp-Name": name } : {}),
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method,
			params: {
				...params,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": "2026-07-28",
					"io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
	const body = await (await handler(request, env, createExecutionContext())).text();
	// The reply is plain JSON or one SSE "data:" line.
	return JSON.parse(body.startsWith("{") ? body : body.split("data: ")[1]);
}

it("serves server/discover, skills/list, skills/get and resources/read", async () => {
	const discover = await call("server/discover");
	expect(discover.result?.capabilities?.extensions, JSON.stringify(discover)).toHaveProperty("io.modelcontextprotocol/skills");

	const list = await call("skills/list");
	expect(list.result?.skills?.[0]?.uri, JSON.stringify(list)).toBe(uri);
	expect(list.result).toMatchObject({ cacheScope: "private", ttlMs: 0 });

	const get = await call("skills/get", { uri });
	expect(get.result?.skill?.resources, JSON.stringify(get)).toEqual(list.result.skills[0].resources);

	const read = await call("resources/read", { uri }, uri);
	expect(read.result?.contents?.[0]?.text, JSON.stringify(read)).toBe(text);
	expect(read.result).toMatchObject({ cacheScope: "private" });

	const unknown = await call("skills/get", { uri: "skill://nope/SKILL.md" });
	expect(unknown.error?.code, JSON.stringify(unknown)).toBe(-32602);
});
