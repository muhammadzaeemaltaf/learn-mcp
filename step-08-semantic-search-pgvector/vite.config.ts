import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare()],
	// Without this, zod is never initialised for the MCP SDK and the Worker fails to start.
	resolve: { alias: { "zod/v4": "zod" } },
	server: { port: 8787, strictPort: true },
});
