import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-08",
		compatibilityDate: "2026-12-11",
		entrypoint: "src/index.ts",
		workersDev: true,
		// Preview URLs keep old versions reachable, with these databases.
		previewUrls: false,
		env: {
			// The public origin: the OAuth issuer and token audience are built from it.
			// The dev server (mode "development") uses localhost; .dev.vars cannot override a text binding.
			BETTER_AUTH_URL: bindings.text(mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-08.zaeem-learn.workers.dev"),
			// Set with `cf workers secrets update`; never written here.
			BETTER_AUTH_SECRET: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
			// Better Auth's users, companies, sessions and OAuth clients. Auth data only.
			AUTH_DB: bindings.d1({ name: "learn-mcp-step-08-auth", id: "fd27a868-3ee8-4b01-bb05-236cb7b31c51" }),
			// Neon (step-08 branch) through Hyperdrive, as the stockroom_connector role, with query caching off:
			// a cached result does not know which company the transaction was set to.
			// This step's own configs, for the step-08 branches.
			HYPERDRIVE: bindings.hyperdrive({ id: "cf85895f1f8949a0a369ce2ddf70ef98" }),
			// The enterprise company's own Neon database. The tenants table in D1 names this binding.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "234a1eac1c68473480c2369175e8123e" }),
			// Workers AI, for bge-m3 embeddings. Local dev calls the real model, so it needs a cf login.
			AI: bindings.ai(),
			// Company settings, cached for a minute under org:<orgId>:settings.
			SETTINGS_KV: bindings.kv({ id: "13ed5ba42c8a4a5b92313321cd29a786" }),
		},
	},
}));
