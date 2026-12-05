// Pure helpers for scripts that touch a database: which connection string and which expected host belong to a target.
// A target is "shared" or a dedicated binding such as HYPERDRIVE_ENTERPRISE. Nothing here prints a connection string.
export const SHARED = "shared";
const BINDING = /^HYPERDRIVE_[A-Z0-9_]+$/;
type Env = Record<string, string | undefined>;
export type Target = { target: string; label: string; url: string };

export function varNames(target: string) {
  if (target === SHARED) return { url: "MIGRATION_DATABASE_URL", expected: "EXPECTED_DB_HOST" };
  if (!BINDING.test(target)) throw new Error(`A target is "shared" or a binding like HYPERDRIVE_ENTERPRISE, not "${target}".`);
  return { url: `MIGRATION_DATABASE_URL_${target}`, expected: `EXPECTED_DB_HOST_${target}` };
}

/** Throws unless the target's host is exactly the one you said to expect. Hosts are not secret; passwords are never in the messages. */
export function checkTarget(env: Env, target: string): Target {
  const names = varNames(target);
  const url = env[names.url];
  if (!url) throw new Error(`Set ${names.url} for the ${target} target.`);
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    throw new Error(`${names.url} is not a connection string.`);
  }
  if (hostname.includes("-pooler")) throw new Error(`${names.url}: use the direct connection string, not the -pooler one.`);
  const label = hostname.split(".")[0];
  const expected = env[names.expected];
  if (!expected) throw new Error(`Set ${names.expected} to the host you expect for the ${target} target (it is ${label}).`);
  if (label !== expected) throw new Error(`The ${target} target is ${label}, but you expected ${expected}. Stopped before connecting.`);
  return { target, label, url };
}

/** Shared first, then one target per binding. Refuses a connection string for a binding D1 does not list. */
export function planTargets(env: Env, bindings: string[]): Target[] {
  const wanted = [...new Set(bindings)].sort();
  for (const name of Object.keys(env)) {
    const match = /^MIGRATION_DATABASE_URL_(.+)$/.exec(name);
    if (match && !wanted.includes(match[1])) throw new Error(`${name} is set, but no enterprise company in the tenants table uses ${match[1]}.`);
  }
  return [SHARED, ...wanted].map((target) => checkTarget(env, target));
}

/** Reads `wrangler d1 execute --json` output for: select distinct hyperdrive_binding from tenants ... */
export function parseBindings(json: string): string[] {
  const parsed: unknown = JSON.parse(json);
  const results = Array.isArray(parsed) ? (parsed[0] as { results?: unknown })?.results : undefined;
  if (!Array.isArray(results)) throw new Error("Unexpected output from wrangler d1 execute.");
  return results.map((row: { hyperdrive_binding?: unknown }) => {
    if (typeof row.hyperdrive_binding !== "string" || !BINDING.test(row.hyperdrive_binding)) throw new Error("A tenants row has no valid binding.");
    return row.hyperdrive_binding;
  });
}

/** Splits `<company id> [--target BINDING]` into the target and the plain arguments, in any order. */
export function parseTargetArgs(args: string[]) {
  const flag = args.indexOf("--target");
  const target = flag === -1 ? SHARED : (args[flag + 1] ?? "");
  const rest = args.filter((arg, i) => !arg.startsWith("--") && (flag === -1 || i !== flag + 1));
  return { target, rest };
}

/** `--only shared` or `--only HYPERDRIVE_ENTERPRISE`: migrate one target, so a company that is not in D1 yet can still be migrated. */
export function parseOnly(args: string[]) {
  const flag = args.indexOf("--only");
  if (flag === -1) return undefined;
  const target = args[flag + 1] ?? "";
  if (target !== SHARED && !BINDING.test(target)) throw new Error('--only takes "shared" or a binding like HYPERDRIVE_ENTERPRISE.');
  return target;
}
