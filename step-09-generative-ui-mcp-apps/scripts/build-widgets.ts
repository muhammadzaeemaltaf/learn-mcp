// Bundles widgets/src into one self-contained HTML file: the sandbox blocks CDNs, so everything is inlined.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "vite";

const root = join(import.meta.dirname, "../widgets");
const result = await build({
  configFile: false,
  root,
  logLevel: "warn",
  define: { "process.env.NODE_ENV": '"production"' },
  build: { write: false, lib: { entry: "src/main.tsx", formats: ["iife"], name: "widgets" } },
});
const output = (Array.isArray(result) ? result : [result]).flatMap((r) => ("output" in r ? r.output : []));
const js = output.map((file) => (file.type === "chunk" ? file.code : "")).join("");
const css = output.map((file) => (file.type === "asset" && file.fileName.endsWith(".css") ? String(file.source) : "")).join("");
if (!js || !css) throw new Error("The widget build produced no script or no styles.");

// __VIEW__ comes before the script, so the server's first-match replace cannot hit the bundle.
const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>
<body data-view="__VIEW__"><div id="root"></div><script>${js.replace(/<\/script/gi, "<\\/script")}</script></body>
</html>
`;
mkdirSync(join(root, "dist"), { recursive: true });
writeFileSync(join(root, "dist/widget.html"), html);
console.log(`widgets/dist/widget.html: ${Math.round(html.length / 1024)} KB, ${Math.round(gzipSync(html).length / 1024)} KB gzipped`);
