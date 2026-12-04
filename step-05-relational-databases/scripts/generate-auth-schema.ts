// Writes the SQL that takes an empty database to Better Auth's schema.
// shortcut: first migration only; a later schema change needs a diff against the existing migrations.
import { existsSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { getMigrations } from "better-auth/db/migration";
import { authOptions } from "../src/auth-options.ts";

const file = new URL("../migrations/0001_better_auth.sql", import.meta.url);
// An applied migration must never be rewritten.
if (existsSync(file)) throw new Error("migrations/0001_better_auth.sql already exists.");

const memory = new DatabaseSync(":memory:");
const { compileMigrations } = await getMigrations({
  ...authOptions({
    db: undefined as never, // only used while serving requests
    baseURL: "http://localhost:8787",
    secret: "schema-generation-only-not-a-real-secret",
    google: { clientId: "unused", clientSecret: "unused" },
    fetchClientMetadataResource: async () => {
      throw new Error("Schema generation fetches nothing.");
    },
  }),
  database: memory,
});
writeFileSync(file, `${await compileMigrations()}\n`);
console.log("Wrote migrations/0001_better_auth.sql");
