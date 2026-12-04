import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./test/db/guard";

// Runs tests inside workerd, using the same entry point and date as deploy.
async function workers(DATABASE_URL: string, extra: Record<string, unknown> = {}) {
  return cloudflareTest({
    wrangler: { configPath: "./wrangler.jsonc" },
    miniflare: {
      bindings: {
        BETTER_AUTH_URL: "http://localhost:8787",
        BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough-123",
        GOOGLE_CLIENT_ID: "test-google-id",
        GOOGLE_CLIENT_SECRET: "test-google-secret",
        DATABASE_URL,
        TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        ...extra,
      },
    },
  });
}

const sqlDir = join(import.meta.dirname, "db/migrations");
const salesSql = readdirSync(sqlDir).filter((name) => name.endsWith(".sql")).sort().map((name) => readFileSync(join(sqlDir, name), "utf8"));

export default defineConfig(async () => ({
  test: {
    projects: [
      {
        // No real database: db.invalid is a reserved name.
        plugins: [workers("postgresql://test:test@db.invalid/test")],
        test: { name: "worker", include: ["test/*.test.ts"] },
      },
      // Plain Node, against the Neon test branch. A sleeping branch is slow to wake.
      { test: { name: "db", include: ["test/db/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 } },
      // The real tools against the test branch. It runs after "db": both wipe that branch.
      {
        plugins: [workers(testDatabaseUrl(), { SALES_SQL: salesSql })],
        test: { deps: { optimizer: { ssr: { enabled: true, include: ["pg"], rolldownOptions: { external: [...builtinModules, /^node:/, /^cloudflare:/], resolve: { conditionNames: ["workerd", "require", "default"] } } } } }, name: "tools", include: ["test/tools/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000, sequence: { groupOrder: 1 } },
      },
    ],
  },
}));
