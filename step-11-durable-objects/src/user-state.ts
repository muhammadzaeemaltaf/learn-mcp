// One object per signed-in person, for state that must be exact: the draft order and the write rate limit.
// Every method reads and writes with synchronous storage and no await, so no other call can slip in between.
import { DurableObject, env } from "cloudflare:workers";
import { toolError } from "./replies";
import { tenantObjectName } from "./tenant-names";
import type { TenantContext } from "./tenant";

// "unknown": a submit failed where the order may or may not have been saved. Only clear() is allowed then.
export type Draft = { customer_email: string; items: { product_name: string; quantity: number }[]; status: "open" | "submitting" | "unknown" };
type Stored = Draft & { ticket?: string; markedAt?: number };
export type Outcome = "saved" | "not_saved" | "unknown";

export const WRITE_LIMIT = 20; // write-tool calls per person
export const WINDOW_MS = 60_000; // in any 60 seconds
export const MAX_LINES = 20; // the same as create_order
// A submit that never reported back (the Worker died) stops blocking clear() after this.
export const STALE_MS = 5 * 60_000;

const BUSY = "This draft is being submitted right now, so it cannot be changed or submitted again. Wait a moment, then call view_draft.";
const UNSURE = "An earlier submit may or may not have saved this order. Check list_orders, then call clear_draft before building a new draft.";

const visible = ({ customer_email, items, status }: Stored): Draft => ({ customer_email, items, status });

export class UserState extends DurableObject<Env> {
  private read() {
    return this.ctx.storage.kv.get<Stored>("draft");
  }
  private write(draft: Stored) {
    this.ctx.storage.kv.put("draft", draft);
  }

  /**
   * Counts one write call, or says how long to wait. The read, the check and the write have no await between
   * them, so simultaneous calls cannot all see the same count. A refused call is not counted.
   */
  takeWrite(): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const now = Date.now();
    const recent = (this.ctx.storage.kv.get<number[]>("writes") ?? []).filter((at) => at > now - WINDOW_MS);
    if (recent.length >= WRITE_LIMIT) return { ok: false, retryAfterSeconds: Math.ceil((recent[0] + WINDOW_MS - now) / 1000) };
    this.ctx.storage.kv.put("writes", [...recent, now]);
    return { ok: true };
  }

  view(): Draft | null {
    const draft = this.read();
    return draft ? visible(draft) : null;
  }

  /** Sets the TOTAL quantity of one product, so a repeated call changes nothing. 0 removes the product. */
  setItem(customer_email: string, product_name: string, quantity: number): { draft: Draft | null } | { problem: string } {
    const draft = this.read() ?? { customer_email, items: [], status: "open" as const };
    if (draft.status !== "open") return { problem: draft.status === "submitting" ? BUSY : UNSURE };
    if (draft.customer_email !== customer_email) {
      return { problem: `The open draft is for ${JSON.stringify(draft.customer_email)}. Submit it or call clear_draft before starting one for another customer. Nothing was changed.` };
    }
    const at = draft.items.findIndex((item) => item.product_name === product_name);
    if (quantity === 0) {
      if (at !== -1) draft.items.splice(at, 1);
    } else if (at !== -1) draft.items[at] = { product_name, quantity };
    else if (draft.items.length >= MAX_LINES) return { problem: `A draft holds at most ${MAX_LINES} products. Nothing was changed.` };
    else draft.items.push({ product_name, quantity });

    if (draft.items.length === 0) {
      this.ctx.storage.kv.delete("draft");
      return { draft: null };
    }
    this.write(draft);
    return { draft: visible(draft) };
  }

  clear(): { cleared: boolean } | { problem: string } {
    const draft = this.read();
    if (draft?.status === "submitting" && Date.now() - (draft.markedAt ?? 0) < STALE_MS) return { problem: BUSY };
    return { cleared: this.ctx.storage.kv.delete("draft") };
  }

  /** Marks the draft as submitting before anything is written to the database. */
  beginSubmit(): { draft: Draft; ticket: string } | { problem: string } {
    const draft = this.read();
    if (!draft) return { problem: "There is no draft to submit. Build one with add_to_draft." };
    if (draft.status !== "open") return { problem: draft.status === "submitting" ? BUSY : UNSURE };
    const ticket = crypto.randomUUID();
    this.write({ ...draft, status: "submitting", ticket, markedAt: Date.now() });
    return { draft: visible(draft), ticket };
  }

  /** The ticket stops a late report from touching a newer draft. */
  finishSubmit(ticket: string, outcome: Outcome) {
    const draft = this.read();
    if (!draft || draft.ticket !== ticket) return;
    if (outcome === "saved") this.ctx.storage.kv.delete("draft");
    else this.write({ customer_email: draft.customer_email, items: draft.items, status: outcome === "not_saved" ? "open" : "unknown" });
  }
}

/** The caller's own object. Takes the identity from the verified token, never a name or ID from tool input. */
// The cast: a binding declared by worker name carries no class type.
export const userState = (ctx: Pick<TenantContext, "orgId" | "userId">) =>
  (env.USER_STATE as unknown as DurableObjectNamespace<UserState>).getByName(tenantObjectName(ctx));

/** Call first in every write tool, and return the result if there is one. If the count can't be read, refuse. */
export async function rateLimited(ctx: Pick<TenantContext, "orgId" | "userId">, tool: string) {
  try {
    const slot = await userState(ctx).takeWrite();
    if (slot.ok) return undefined;
    return toolError(
      `Rate limit: at most ${WRITE_LIMIT} changes a minute. Nothing was changed. Wait ${slot.retryAfterSeconds} seconds, then call ${tool} again.`,
    );
  } catch (error) {
    console.error(`${tool} rate limit check failed:`, (error as Error).name);
    return toolError(`The change limit could not be checked, so nothing was changed. Wait a moment, then call ${tool} again.`);
  }
}
