// Plain Node: reads source files, never connects. Tool code must not know which tier a company is on.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

for (const file of ["src/sales-tools.ts", "src/order-tools.ts", "src/draft-tools.ts", "src/search-tools.ts", "src/skills.ts"]) {
  it(`${file} neither reads the tier or binding nor touches the database driver or bindings`, () => {
    const source = readFileSync(join(import.meta.dirname, "../..", file), "utf8");
    expect(source).not.toMatch(/\btier\b|hyperdriveBinding|HYPERDRIVE|from "pg"|cloudflare:workers|tenant-route/);
  });
}
