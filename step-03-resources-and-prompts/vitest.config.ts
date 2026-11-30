import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Runs tests inside workerd, using the same entry point and date as deploy.
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
});
