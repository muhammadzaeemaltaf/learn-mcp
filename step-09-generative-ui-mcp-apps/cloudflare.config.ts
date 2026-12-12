import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-09",
		compatibilityDate: "2026-12-12",
		entrypoint: "src/index.ts",
		workersDev: true,
		// Preview URLs keep old versions reachable, with these databases.
		previewUrls: false,
		env: {
			// The public origin: the OAuth issuer and token audience are built from it.
			// The dev server (mode "development") uses localhost; .dev.vars cannot override a text binding.
			BETTER_AUTH_URL: bindings.text(mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-09.zaeem-learn.workers.dev"),
			// Set with `cf workers secrets update`; never written here.
			BETTER_AUTH_SECRET: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
			// Better Auth's users, companies, sessions and OAuth clients. Auth data only.
			AUTH_DB: bindings.d1({ name: "learn-mcp-step-09-auth", id: "52b3250e-fca8-4e36-b287-26e53f44a74f" }),
			// Neon (step-09 branch) through Hyperdrive, as the stockroom_connector role, with query caching off:
			// a cached result does not know which company the transaction was set to.
			// This step's own configs, for the step-09 branches.
			HYPERDRIVE: bindings.hyperdrive({ id: "1073b18d9f2e484cba31892886b36aec" }),
			// The enterprise company's own Neon database. The tenants table in D1 names this binding.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "467c7b43872540d1aaafa819896d467d" }),
			// Workers AI, for bge-m3 embeddings. Local dev calls the real model, so it needs a cf login.
			AI: bindings.ai(),
			// Company settings, cached for a minute under org:<orgId>:settings.
			SETTINGS_KV: bindings.kv({ id: "606d576fe8e24176bf9e182214123467" }),
		},
	},
}));
