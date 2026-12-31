import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl, testEnterpriseDatabaseUrl } from "./test/db/guard";

const NOWHERE = "postgresql://test:test@db.invalid/test"; // db.invalid is a reserved name
// The plugin wants a local string for the binding; each project below overrides it.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = NOWHERE;
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = NOWHERE;

// Runs tests inside workerd, using the same entry point and date as deploy.
async function workers(hyperdrive: string, extra: Record<string, unknown> = {}, hyperdrives: Record<string, string> = {}) {
  return cloudflareTest({
    config: true,
    // No network and no Cloudflare login: the AI binding is never called, because EMBEDDINGS=test.
    remoteBindings: false,
    miniflare: {
      // The dedicated binding exists too, pointing nowhere until a test gives a company that tier.
      hyperdrives: { HYPERDRIVE: hyperdrive, HYPERDRIVE_ENTERPRISE: NOWHERE, ...hyperdrives },
      bindings: {
        BETTER_AUTH_URL: "http://localhost:8787",
        EMBEDDINGS: "test",
        BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough-123",
        GOOGLE_CLIENT_ID: "test-google-id",
        GOOGLE_CLIENT_SECRET: "test-google-secret",
        TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        ...extra,
      },
    },
  });
}

// Same as vite.config.ts: without this, zod is never initialised for the MCP SDK.
const resolve = { alias: { "zod/v4": "zod" } };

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
    resolve,
    plugins: [await workers(role === "owner" ? url.href : connector.href, { SALES_SQL: salesSql, OWNER_URL: url.href, CONNECTOR_PASSWORD: password })],
    // One file at a time: each wipes the branch.
    test: { name, include, deps, testTimeout: 180_000, hookTimeout: 180_000, fileParallelism: false, sequence: { groupOrder } },
  };
}

// Two companies on two tiers: HYPERDRIVE is the shared test branch, HYPERDRIVE_ENTERPRISE the dedicated one, both as the connector role.
// Without the dedicated URL the project still loads, and its tests fail with the reason.
async function tenancy() {
  let enterprise: string | undefined;
  let problem = "";
  try {
    enterprise = testEnterpriseDatabaseUrl();
  } catch (error) {
    problem = (error as Error).message;
  }
  const direct = (url: string) => {
    const copy = new URL(url);
    copy.hostname = copy.hostname.replace("-pooler.", ".");
    return copy;
  };
  const password = randomBytes(24).toString("base64url");
  const asConnector = (url: URL) => {
    const copy = new URL(url);
    copy.username = "stockroom_connector";
    copy.password = password;
    return copy.href;
  };
  const shared = direct(testDatabaseUrl());
  const dedicated = enterprise ? direct(enterprise) : new URL(NOWHERE);
  return {
    resolve,
    plugins: [
      await workers(asConnector(shared), {
        SALES_SQL: salesSql,
        OWNER_URL: shared.href,
        ENTERPRISE_OWNER_URL: dedicated.href,
        CONNECTOR_PASSWORD: password,
        // The tests wipe both databases, so they refuse unless both hosts are named here.
        EXPECTED_DB_HOST: process.env.EXPECTED_DB_HOST ?? "",
        EXPECTED_DB_HOST_ENTERPRISE: process.env.EXPECTED_DB_HOST_ENTERPRISE ?? "",
        TENANCY_PROBLEM: problem,
      }, { HYPERDRIVE_ENTERPRISE: enterprise ? asConnector(dedicated) : NOWHERE }),
    ],
    test: { name: "tenancy", include: ["test/tenancy/*.test.ts"], deps, testTimeout: 180_000, hookTimeout: 180_000, fileParallelism: false, sequence: { groupOrder: 3 } },
  };
}

export default defineConfig(async () => ({
  test: {
    projects: [
      // No real database.
      { resolve, plugins: [await workers(NOWHERE)], test: { name: "worker", include: ["test/*.test.ts"], deps } },
      // Plain Node, against the Neon test branch. A sleeping branch is slow to wake.
      { test: { name: "db", include: ["test/db/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false } },
      // These run after "db" and one after the other: all of them wipe the test branch.
      await tools("matrix", ["test/tools/*.test.ts"], 1, "connector"),
      await tools("query-check", ["test/tools/sales.test.ts", "test/tools/search.test.ts"], 2, "owner"),
      await tenancy(),
    ],
  },
}));
