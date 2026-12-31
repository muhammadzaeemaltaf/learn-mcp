// Creates this step's two Hyperdrive configs from the .prod connector files and writes their ids into cloudflare.config.ts.
// Run it in your own terminal: node scripts/hyperdrive-create.ts. Prints hostnames and variable names only.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

const root = join(import.meta.dirname, "..");
const cf = join(root, "node_modules/.bin/cf");
const TARGETS = [
  { file: ".dev.vars.hyperdrive.prod", binding: "HYPERDRIVE", name: "learn-mcp-step-12", placeholder: "TODO-HYPERDRIVE-ID" },
  { file: ".dev.vars.hyperdrive.enterprise.prod", binding: "HYPERDRIVE_ENTERPRISE", name: "learn-mcp-step-12-enterprise", placeholder: "TODO-HYPERDRIVE-ENTERPRISE-ID" },
];

export function origin(connectionString: string) {
  const url = new URL(connectionString);
  if (url.username !== "stockroom_connector") throw new Error("Refusing: the login is not stockroom_connector.");
  // These would override the login or host checked here.
  if (["user", "password", "host", "options"].some((key) => url.searchParams.has(key))) throw new Error("Refusing: the query string overrides the login or host.");
  if (url.hostname.split(".")[0]!.endsWith("-pooler")) throw new Error("Refusing: use the direct host, Hyperdrive does the pooling.");
  return {
    scheme: "postgresql",
    host: url.hostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: url.username,
    password: decodeURIComponent(url.password),
  };
}

function main() {
  // Check both files before creating anything.
  const planned = TARGETS.map((target) => {
    const variable = `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${target.binding}`;
    const value = parseEnv(readFileSync(join(root, target.file), "utf8"))[variable];
    if (!value) throw new Error(`${target.file} has no ${variable}.`);
    return { ...target, origin: origin(value) };
  });
  const list = execFileSync(cf, ["hyperdrive", "list"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const existing = JSON.parse(list.slice(list.indexOf("["))) as { name: string; origin: { host: string } }[];
  for (const { name, origin } of planned) {
    const clash = existing.find((config) => config.origin.host === origin.host && config.name !== name);
    if (clash) throw new Error(`Refusing: ${origin.host} already belongs to ${clash.name}.`);
  }
  for (const { name, placeholder, origin } of planned) {
    const configPath = join(root, "cloudflare.config.ts");
    const config = readFileSync(configPath, "utf8");
    if (!config.includes(placeholder)) {
      console.log(`${name}: cloudflare.config.ts already has an id, skipped.`);
      continue;
    }
    console.log(`Creating ${name} for host ${origin.host}`);
    let out: string;
    try {
      // shortcut: the password is in this process's arguments while cf runs; fine on your own machine, not on a shared one.
      const body = JSON.stringify({ name, origin, caching: { disabled: true } });
      out = execFileSync(cf, ["hyperdrive", "create", "--body", body], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      // The error object repeats the arguments, password included, so only cf's own message is shown, redacted.
      const { stderr = "" } = error as { stderr?: string };
      throw new Error(`cf failed: ${stderr.replaceAll(origin.password, "***")}`);
    }
    const { id } = JSON.parse(out.slice(out.indexOf("{"))) as { id: string };
    writeFileSync(configPath, config.replace(placeholder, id));
    console.log(`Created ${name}: ${id}`);
  }
}

if (import.meta.main) main();
