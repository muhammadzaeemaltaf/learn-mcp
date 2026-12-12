/// <reference types="vite/client" />
// Widgets show text that users wrote, so it must never be parsed as HTML.
import { expect, it } from "vitest";

const sources = import.meta.glob<string>("../widgets/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });

it("no widget source writes raw HTML", () => {
  expect(Object.keys(sources).length).toBeGreaterThanOrEqual(4);
  for (const [file, code] of Object.entries(sources)) expect(code, file).not.toMatch(/innerHTML|dangerouslySetInnerHTML/);
});
