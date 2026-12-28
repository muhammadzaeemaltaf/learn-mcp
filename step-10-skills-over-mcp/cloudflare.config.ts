import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-10",
		compatibilityDate: "2026-12-22",
		entrypoint: "src/index.ts",
		workersDev: true,
		// Preview URLs keep old versions reachable, with these databases.
		previewUrls: false,
		env: {
			// The public origin: the OAuth issuer and token audience are built from it.
			// The dev server (mode "development") uses localhost; .dev.vars cannot override a text binding.
			BETTER_AUTH_URL: bindings.text(mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-10.zaeem-learn.workers.dev"),
			// Set with `cf workers secrets update`; never written here.
			BETTER_AUTH_SECRET: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
			// Better Auth's users, companies, sessions and OAuth clients. Auth data only.
			AUTH_DB: bindings.d1({ name: "learn-mcp-step-10-auth", id: "b9c34126-0324-436f-92d9-80fc001e13f7" }),
			// Neon (step-10 branch) through Hyperdrive, as the stockroom_connector role, with query caching off:
			// a cached result does not know which company the transaction was set to.
			// This step's own configs, for the step-10 branches.
			HYPERDRIVE: bindings.hyperdrive({ id: "c943b538c2d54c2e92d61f5a82baa320" }),
			// The enterprise company's own Neon database. The tenants table in D1 names this binding.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "67935f9f47a84eae9cccf83d19eb4e6b" }),
			// Workers AI, for bge-m3 embeddings. Local dev calls the real model, so it needs a cf login.
			AI: bindings.ai(),
			// Company settings, cached for a minute under org:<orgId>:settings.
			SETTINGS_KV: bindings.kv({ id: "f5371ded0beb41f0874823f3c2547115" }),
		},
	},
}));
