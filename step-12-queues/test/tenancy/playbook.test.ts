// Company A (shared database) and company B (dedicated): neither can ever see the other's playbook. Wipes both test branches.
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, expect, it } from "vitest";
import { rpc } from "../mcp-call";
import { A, B, run, twoTiers } from "./setup";

const SHARED = "skill://monthly-sales-review/SKILL.md";
const COMPANY = "skill://company-playbook/SKILL.md";

let w: Awaited<ReturnType<typeof twoTiers>>;
beforeAll(async () => {
  w = await twoTiers();
}, 240_000);
afterAll(async () => {
  await w?.ownerShared.end();
  await w?.ownerEnterprise.end();
});

type Entry = { uri: string; resources: { uri: string; digest: string; size: number }[] };
async function ask(token: string, method: string, params: object = {}, name?: string) {
  const body = await (await rpc(token, method, params, name)).text();
  return { body, ...(JSON.parse(body) as { result?: any; error?: { code: number } }) }; // any: each method has its own shape
}
const list = async (token: string) => (await ask(token, "skills/list")).result.skills as Entry[];
const read = (token: string, uri = COMPANY) => ask(token, "resources/read", { uri }, uri);
const digestOf = async (token: string, uri: string) => (await list(token)).find((s) => s.uri === uri)!.resources[0].digest;
const playbook = (marker: string, target = 1000) => ({ monthly_sales_target: target, product_terms: [`${marker}term`], signoff_steps: [`${marker}step`] });
const save = async (token: string, data: object) => {
  const reply = await run(token, "update_company_playbook", data);
  expect(reply.isError, reply.text).toBe(false);
};

it("a company with no playbook sees only the shared skill, even when the other company has one", async () => {
  for (const token of [w.tokenA, w.tokenB]) expect((await list(token)).map((s) => s.uri)).toEqual([SHARED]);
  await save(w.tokenA, playbook("ZZA-"));
  expect((await list(w.tokenA)).map((s) => s.uri)).toEqual([SHARED, COMPANY]);
  expect((await list(w.tokenB)).map((s) => s.uri)).toEqual([SHARED]);
  expect((await ask(w.tokenB, "skills/get", { uri: COMPANY })).error?.code).toBe(-32602);
  const stolen = await read(w.tokenB);
  expect(stolen.result).toBeUndefined();
  expect(stolen.body).not.toContain("ZZA-");
});

it("each company reads only its own, through list, get and read, always private, with matching digests", async () => {
  await save(w.tokenB, playbook("ZZB-", 2000));
  for (const [token, mine, theirs] of [[w.tokenA, "ZZA-", "ZZB-"], [w.tokenB, "ZZB-", "ZZA-"]]) {
    const listed = await ask(token, "skills/list");
    const got = await ask(token, "skills/get", { uri: COMPANY });
    const file = await read(token);
    for (const reply of [listed, got, file]) {
      expect(reply.result.cacheScope).toBe("private");
      expect(reply.body).not.toContain(theirs);
    }
    const text: string = file.result.contents[0].text;
    expect(text).toContain(`${mine}term`);
    const bytes = new TextEncoder().encode(text);
    const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(got.result.skill.resources).toEqual([{ uri: COMPANY, digest: `sha256:${hex}`, size: bytes.length }]);
    expect(listed.result.skills[1]).toEqual(got.result.skill);
    expect((await read(token, SHARED)).result.cacheScope).toBe("private");
  }
});

it("made-up URIs naming a company or climbing out find nothing", async () => {
  for (const uri of [`skill://${A}/company-playbook/SKILL.md`, `skill://company-playbook/${A}/SKILL.md`, "skill://company-playbook/../company-playbook/SKILL.md", `skill://company-playbook/SKILL.md?org=${A}`]) {
    expect((await ask(w.tokenB, "skills/get", { uri })).error?.code, uri).toBe(-32602);
    const file = await read(w.tokenB, uri);
    expect(file.result, uri).toBeUndefined();
    expect(file.body, uri).not.toContain("ZZA-");
  }
});

it("a change moves only that company's digest", async () => {
  const before = { a: await digestOf(w.tokenA, COMPANY), b: await digestOf(w.tokenB, COMPANY), shared: await digestOf(w.tokenA, SHARED) };
  await save(w.tokenA, { signoff_steps: ["ZZA-new step"] });
  expect(await digestOf(w.tokenA, COMPANY)).not.toBe(before.a);
  expect(await digestOf(w.tokenB, COMPANY)).toBe(before.b);
  expect(await digestOf(w.tokenA, SHARED)).toBe(before.shared);
  expect((await read(w.tokenA)).body).toContain("ZZA-term");
});

it("a member and a demoted admin cannot change it, and nothing changes", async () => {
  const member = await w.people.join("user-3", A, "member");
  const before = await digestOf(member, COMPANY);
  expect((await run(member, "update_company_playbook", playbook("HACK-"))).text).toContain("403 Forbidden");
  await env.AUTH_DB.prepare("update member set role = 'member' where userId = 'user-2' and organizationId = ?").bind(B).run();
  expect((await run(w.tokenB, "update_company_playbook", playbook("HACK-"))).text).toContain("403 Forbidden");
  expect(await digestOf(member, COMPANY)).toBe(before);
  expect((await read(w.tokenB)).body).not.toContain("HACK-");
});
