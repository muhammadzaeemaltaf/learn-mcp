import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./test/db/guard";

const NOWHERE = "postgresql://test:test@db.invalid/test"; // db.invalid is a reserved name
// Wrangler wants a local string for the binding; each project below overrides it.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = NOWHERE;

// Runs tests inside workerd, using the same entry point and date as deploy.
async function workers(hyperdrive: string, extra: Record<string, unknown> = {}) {
  return cloudflareTest({
    wrangler: { configPath: "./wrangler.jsonc" },
    miniflare: {
      hyperdrives: { HYPERDRIVE: hyperdrive },
      bindings: {
        BETTER_AUTH_URL: "http://localhost:8787",
        BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough-123",
        GOOGLE_CLIENT_ID: "test-google-id",
        GOOGLE_CLIENT_SECRET: "test-google-secret",
        TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        ...extra,
      },
    },
  });
}

const sqlDir = join(import.meta.dirname, "db/migrations");
const salesSql = readdirSync(sqlDir).filter((name) => name.endsWith(".sql")).sort().map((name) => readFileSync(join(sqlDir, name), "utf8"));

const deps = { optimizer: { ssr: { enabled: true, include: ["pg"], rolldownOptions: { external: [...builtinModules, /^node:/, /^cloudflare:/], resolve: { conditionNames: ["workerd", "require", "default"] } } } } };

// The real tools against the test branch, with the Worker logged in as one role or the other.
async function tools(name: string, include: string[], groupOrder: number, role: "connector" | "owner") {
  const url = new URL(testDatabaseUrl());
  url.hostname = url.hostname.replace("-pooler.", ".");
  const password = randomBytes(24).toString("base64url");
  const connector = new URL(url);
  connector.username = "stockroom_connector";
  connector.password = password;
  return {
    plugins: [await workers(role === "owner" ? url.href : connector.href, { SALES_SQL: salesSql, OWNER_URL: url.href, CONNECTOR_PASSWORD: password })],
    // One file at a time: each wipes the branch.
    test: { name, include, deps, testTimeout: 180_000, hookTimeout: 180_000, fileParallelism: false, sequence: { groupOrder } },
  };
}

export default defineConfig(async () => ({
  test: {
    projects: [
      // No real database.
      { plugins: [await workers(NOWHERE)], test: { name: "worker", include: ["test/*.test.ts"], deps } },
      // Plain Node, against the Neon test branch. A sleeping branch is slow to wake.
      { test: { name: "db", include: ["test/db/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false } },
      // These run after "db" and one after the other: all of them wipe the test branch.
      await tools("matrix", ["test/tools/*.test.ts"], 1, "connector"),
      await tools("query-check", ["test/tools/sales.test.ts"], 2, "owner"),
    ],
  },
}));
