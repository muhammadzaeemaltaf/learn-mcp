import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-12",
		compatibilityDate: "2026-12-22",
		entrypoint: "src/index.ts",
		workersDev: true,
		// Preview URLs keep old versions reachable, with these databases.
		previewUrls: false,
		// The classes this Worker provides. Durable Objects on the Free plan must use SQLite storage.
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
		},
		// The consumer side of the import queue: Cloudflare calls this Worker's queue() handler.
		triggers: [
			triggers.queue({
				name: "learn-mcp-step-12-order-imports",
				maxBatchSize: 5, // messages per call, so at most 250 rows
				maxBatchTimeout: 5, // seconds to wait for a batch to fill
				maxConcurrency: 1, // one consumer at a time: order numbers are locked per company
				maxRetries: 3,
				retryDelay: 30, // seconds, so a short database outage can pass
				deadLetterQueue: "learn-mcp-step-12-order-imports-dlq",
			}),
			// Messages that ran out of retries: their rows are marked failed, so the import still finishes.
			triggers.queue({
				name: "learn-mcp-step-12-order-imports-dlq",
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxConcurrency: 1,
				maxRetries: 10, // there is no queue after this one, so keep trying
				retryDelay: 300,
			}),
		],
		env: {
			// The public origin: the OAuth issuer and token audience are built from it.
			// The dev server (mode "development") uses localhost; .dev.vars cannot override a text binding.
			BETTER_AUTH_URL: bindings.text(mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-12.zaeem-learn.workers.dev"),
			// Set with `cf workers secrets update`; never written here.
			BETTER_AUTH_SECRET: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
			// Better Auth's users, companies, sessions and OAuth clients. Auth data only.
			AUTH_DB: bindings.d1({ name: "learn-mcp-step-12-auth", id: "809e2ef9-07a7-4b5d-9fa2-1cd965b7c230" }),
			// Neon (step-12 branch) through Hyperdrive, as the stockroom_connector role, with query caching off:
			// a cached result does not know which company the transaction was set to.
			// This step's own configs, for the step-12 branches.
			HYPERDRIVE: bindings.hyperdrive({ id: "ba4f61c2f22841e1b568e9b94870c5f9" }),
			// The enterprise company's own Neon database. The tenants table in D1 names this binding.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "5215c96241b14e6b981a2a5e6b6889c8" }),
			// Workers AI, for bge-m3 embeddings. Local dev calls the real model, so it needs a cf login.
			AI: bindings.ai(),
			// The producer side: bulk_import_orders sends to this queue.
			ORDER_IMPORTS: bindings.queue({ name: "learn-mcp-step-12-order-imports" }),
			// One object per person, named org:<orgId>:user:<userId>.
			USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-12", exportName: "UserState" }),
			// Company settings, cached for a minute under org:<orgId>:settings.
			SETTINGS_KV: bindings.kv({ id: "4fc89384b59d49c98d52e4f254b69d17" }),
		},
	},
}));
