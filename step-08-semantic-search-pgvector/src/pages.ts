import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { env } from "cloudflare:workers";
import type { Auth } from "./auth";
import { companiesOf } from "./auth-options";
import { decideAccept } from "./members";

const CSRF_COOKIE = "__Host-csrf";

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(title: string, body: string, { status = 200, csrf = "" } = {}) {
  // Every form on the page carries the token that the cookie also holds.
  const withToken = body.replaceAll("</form>", `${hidden("csrf", csrf)}</form>`);
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${title}</title>
<style>body{font:1rem system-ui,sans-serif;max-width:24rem;margin:3rem auto;padding:0 1rem}label{display:block;margin:.75rem 0}input:not([type=radio]){display:block;width:100%;box-sizing:border-box;padding:.5rem}button{padding:.5rem 1rem;margin:.5rem .5rem 0 0}dd{margin:0 0 .5rem;overflow-wrap:anywhere}</style>
<main><h1>${title}</h1>${withToken}</main></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        // No form-action rule: Chrome would apply it to the redirect back to the client.
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        "X-Frame-Options": "DENY",
        // "no-referrer" would turn the Origin header of our own forms into "null".
        "Referrer-Policy": "same-origin",
        "Cache-Control": "no-store",
        // Only pages with forms set it, so an error page cannot invalidate an open form.
        ...(csrf ? { "Set-Cookie": `${CSRF_COOKIE}=${csrf}; Path=/; Secure; HttpOnly; SameSite=Lax` } : {}),
      },
    },
  );
}

const problem = (message: string, status: number) =>
  page("Something went wrong", `<p>${escapeHtml(message)}</p><p>Go back to your app and connect again.</p>`, { status });

const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;

function cookie(request: Request, name: string) {
  const pair = request.headers.get("cookie")?.split("; ").find((part) => part.startsWith(`${name}=`));
  return pair?.slice(name.length + 1);
}

// Calls a Better Auth endpoint through its HTTP handler (so rate limits apply),
// carrying over the browser's cookies, and turns its JSON reply into a redirect.
async function forward(auth: Auth, request: Request, path: string, body: object, cookies = request.headers.get("cookie") ?? "") {
  const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json", Origin: env.BETTER_AUTH_URL, Cookie: cookies });
  for (const name of ["cf-connecting-ip", "user-agent"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const response = await auth.handler(
    new Request(`${env.BETTER_AUTH_URL}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
  );
  const data = await response.json<{ url?: string; message?: string; error_description?: string }>().catch(() => null);
  return { response, data };
}

function redirect(to: string, from: Response) {
  const headers = new Headers({ Location: to, "Cache-Control": "no-store" });
  for (const value of from.headers.getSetCookie()) headers.append("Set-Cookie", value);
  return new Response(null, { status: 303, headers });
}

function finish({ response, data }: Awaited<ReturnType<typeof forward>>) {
  if (response.ok && data?.url) return redirect(data.url, response);
  return problem(data?.error_description ?? data?.message ?? "The request was refused.", response.ok ? 400 : response.status);
}

async function signInPage(query: string, csrf: string) {
  return page("Sign in to Stockroom", `<form method="post">${hidden("oauth_query", query)}<button>Continue with Google</button></form>`, { csrf });
}

async function selectCompanyPage(auth: Auth, request: Request, query: string, csrf: string) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return problem("Your sign-in has expired.", 401);
  const options = (await companiesOf(env.AUTH_DB, session.user.id)).map(
    (company) =>
      `<label><input type="radio" name="organizationId" value="${escapeHtml(company.id)}" required> ${escapeHtml(company.name)} (${escapeHtml(company.role)})</label>`,
  );
  return page("Choose a company", `<form method="post">${hidden("oauth_query", query)}${options.join("")}<button>Continue</button></form>`, { csrf });
}

async function consentPage(auth: Auth, request: Request, query: string, csrf: string) {
  // Show nothing from the URL unless this server signed it.
  if (!(await verifyOAuthQueryParams(query, env.BETTER_AUTH_SECRET))) return problem("This link is invalid or has expired.", 400);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return problem("Your sign-in has expired.", 401);
  const params = new URLSearchParams(query);
  const clientId = params.get("client_id") ?? "";
  const client = await env.AUTH_DB.prepare("select name from oauthClient where clientId = ?").bind(clientId).first<{ name: string | null }>();
  const company = (await companiesOf(env.AUTH_DB, session.user.id)).find((c) => c.id === session.session.activeOrganizationId);
  if (!client || !company) return problem("The app or company could not be found.", 400);
  // A self-registered app picks any name: drop hidden and text-reordering
  // characters, and keep it short enough not to push the details off screen.
  const appName = [...(client.name ?? "").replace(/\p{C}/gu, "")].slice(0, 80).join("");
  const rows = [
    ["App name (chosen by the app)", appName || "Unnamed"],
    ["App ID", clientId],
    ["Sends you back to", params.get("redirect_uri") ?? ""],
    ["Company", company.name],
    ["Signed in as", session.user.email],
    ["Asks for", params.get("scope") ?? ""],
  ].map(([label, value]) => `<dt><strong>${label}</strong></dt><dd>${escapeHtml(value)}</dd>`);
  return page(
    "Allow access?",
    `<dl>${rows.join("")}</dl><form method="post">${hidden("oauth_query", query)}<button name="decision" value="allow">Allow</button><button name="decision" value="deny">Deny</button></form>`,
    { csrf },
  );
}

type InvitationRow = { id: string; email: string; role: string; status: string; expiresAt: string; organizationId: string; company: string };

const findInvitation = (id: string) =>
  id
    ? env.AUTH_DB.prepare(
        `select i.id, i.email, i.role, i.status, i.expiresAt, i.organizationId, o.name as company
         from invitation i join organization o on o.id = i.organizationId where i.id = ?`,
      )
        .bind(id)
        .first<InvitationRow>()
    : Promise.resolve(null);

// The link carries only the invitation's ID. What lets someone in is a signed-in Google account whose
// verified email is the one that was invited, so the link alone proves nothing.
async function acceptPage(auth: Auth, request: Request, id: string, csrf: string) {
  const session = await auth.api.getSession({ headers: request.headers });
  const form = (body: string) => page("Join a company", `<form method="post">${hidden("invitation", id)}${body}</form>`, { csrf });
  // Signed-out visitors learn nothing about the invitation, not even that it exists.
  if (!session) return form("<p>Sign in with Google to accept your invitation.</p><button>Continue with Google</button>");
  const invitation = await findInvitation(id);
  const decision = decideAccept(invitation, session.user, new Date());
  if (!decision.ok || !invitation) return page("Join a company", `<p>${escapeHtml(decision.ok ? "This invitation is no longer open." : decision.reason)}</p>`, { status: 403 });
  return form(
    `<p>Join <strong>${escapeHtml(invitation.company)}</strong> as ${escapeHtml(invitation.role)}?</p><p>Signed in as ${escapeHtml(session.user.email)}</p><button>Accept</button>`,
  );
}

export const PAGE_PATHS = new Set(["/sign-in", "/select-company", "/consent", "/accept-invitation"]);

export async function handlePage(auth: Auth, request: Request): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  if (request.method === "GET") {
    const query = search.slice(1);
    // Kept across pages, so a second tab does not break the first one's form.
    // The cookie is Lax so that it also arrives on the way back from Google.
    const csrf = cookie(request, CSRF_COOKIE) || crypto.randomUUID();
    if (pathname === "/sign-in") return signInPage(query, csrf);
    if (pathname === "/select-company") return selectCompanyPage(auth, request, query, csrf);
    if (pathname === "/accept-invitation") return acceptPage(auth, request, new URL(request.url).searchParams.get("invitation") ?? "", csrf);
    return consentPage(auth, request, query, csrf);
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });

  // CSRF: the form must come from this origin and match the cookie set with it.
  const form = await request.formData().catch(() => null);
  const field = (name: string) => {
    const value = form?.get(name);
    return typeof value === "string" ? value : "";
  };
  const token = cookie(request, CSRF_COOKIE);
  if (request.headers.get("origin") !== env.BETTER_AUTH_URL || !token || field("csrf") !== token) {
    return problem("This form could not be verified.", 403);
  }
  const oauth_query = field("oauth_query");

  if (pathname === "/accept-invitation") {
    const id = field("invitation");
    const session = await auth.api.getSession({ headers: request.headers });
    // Not signed in yet: go to Google and come back to this page.
    if (!session) return finish(await forward(auth, request, "/sign-in/social", { provider: "google", callbackURL: `/accept-invitation?invitation=${encodeURIComponent(id)}` }));
    const invitation = await findInvitation(id);
    const decision = decideAccept(invitation, session.user, new Date());
    if (!decision.ok || !invitation) return problem(decision.ok ? "This invitation is no longer open." : decision.reason, 403);
    // One atomic batch: claim the invitation, then add the member once. A second click or a second tab changes nothing.
    const now = new Date().toISOString();
    const [claimed] = await env.AUTH_DB.batch([
      env.AUTH_DB.prepare("update invitation set status = 'accepted' where id = ? and status = 'pending'").bind(id),
      env.AUTH_DB
        .prepare(
          `insert into member (id, organizationId, userId, role, createdAt)
           select ?1, ?2, ?3, ?4, ?5 where not exists (select 1 from member where organizationId = ?2 and userId = ?3)`,
        )
        .bind(crypto.randomUUID(), invitation.organizationId, session.user.id, invitation.role || "member", now),
    ]);
    if (!claimed.meta.changes) return problem("This invitation is no longer open.", 409);
    return page("You joined", `<p>You are now a member of <strong>${escapeHtml(invitation.company)}</strong>.</p><p>Go back to your app, connect again and choose that company.</p>`);
  }

  // Better Auth answers with Google's address and, after the callback, resumes
  // the authorization described by oauth_query.
  if (pathname === "/sign-in") return finish(await forward(auth, request, "/sign-in/social", { provider: "google", oauth_query }));

  if (pathname === "/select-company") {
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) return problem("Your sign-in has expired.", 401);
    const organizationId = field("organizationId");
    const companies = await companiesOf(env.AUTH_DB, session.user.id);
    if (!companies.some((company) => company.id === organizationId)) return problem("You are not a member of that company.", 403);
    const chosen = await forward(auth, request, "/organization/set-active", { organizationId });
    if (!chosen.response.ok) return finish(chosen);
    return finish(await forward(auth, request, "/oauth2/continue", { postLogin: true, oauth_query }));
  }

  const decision = field("decision");
  if (decision !== "allow" && decision !== "deny") return problem("Choose Allow or Deny.", 400);
  return finish(await forward(auth, request, "/oauth2/consent", { accept: decision === "allow", oauth_query }));
}
