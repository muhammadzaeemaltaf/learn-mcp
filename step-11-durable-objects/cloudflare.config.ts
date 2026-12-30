import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-11",
		compatibilityDate: "2026-12-22",
		entrypoint: "src/index.ts",
		workersDev: true,
		// Preview URLs keep old versions reachable, with these databases.
		previewUrls: false,
		// The classes this Worker provides. Durable Objects on the Free plan must use SQLite storage.
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			// The public origin: the OAuth issuer and token audience are built from it.
			// The dev server (mode "development") uses localhost; .dev.vars cannot override a text binding.
			BETTER_AUTH_URL: bindings.text(mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-11.zaeem-learn.workers.dev"),
			// Set with `cf workers secrets update`; never written here.
			BETTER_AUTH_SECRET: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
			// Better Auth's users, companies, sessions and OAuth clients. Auth data only.
			AUTH_DB: bindings.d1({ name: "learn-mcp-step-11-auth", id: "b9237e2d-229d-4b5b-abca-ff8d962b587b" }),
			// Neon (step-11 branch) through Hyperdrive, as the stockroom_connector role, with query caching off:
			// a cached result does not know which company the transaction was set to.
			// This step's own configs, for the step-11 branches.
			HYPERDRIVE: bindings.hyperdrive({ id: "4eca2a07682b428cba5c9d75edfebb9b" }),
			// The enterprise company's own Neon database. The tenants table in D1 names this binding.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "f1aca554130f4dedb36cb5c0b6623f90" }),
			// Workers AI, for bge-m3 embeddings. Local dev calls the real model, so it needs a cf login.
			AI: bindings.ai(),
			// One object per person, named org:<orgId>:user:<userId>.
			USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-11", exportName: "UserState" }),
			// Company settings, cached for a minute under org:<orgId>:settings.
			SETTINGS_KV: bindings.kv({ id: "ebf2ab7f83884794a331a8a582fc6805" }),
		},
	},
}));
