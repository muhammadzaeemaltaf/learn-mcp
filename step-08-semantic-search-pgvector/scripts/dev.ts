// Starts the Vite dev server. The enterprise database has no local connection string until a company is on that tier,
// and the dev server refuses to start without one, so a placeholder that points at nothing stands in until the real file exists.
// npm run dev loads .dev.vars.hyperdrive[.enterprise] first, and this only fills in what is still unset.
import { spawn } from "node:child_process";
import { join } from "node:path";

const NAME = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE";
// Port 1 on localhost: nothing listens there, and it holds no real host or password.
process.env[NAME] ??= "postgres://placeholder:placeholder@127.0.0.1:1/placeholder";

const vite = join(import.meta.dirname, "../node_modules/vite/bin/vite.js");
const child = spawn(process.execPath, [vite, "dev", ...process.argv.slice(2)], { stdio: "inherit" });
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
