// One object per signed-in person, for state that must be exact: the draft order and the write rate limit.
// Every method reads and writes with synchronous storage and no await, so no other call can slip in between.
import { DurableObject, env } from "cloudflare:workers";
import { toolError } from "./replies";
import { tenantObjectName } from "./tenant-names";
import type { TenantContext } from "./tenant";

// "unknown": a submit failed where the order may or may not have been saved. Only clear() is allowed then.
export type Draft = { customer_email: string; items: { product_name: string; quantity: number }[]; status: "open" | "submitting" | "unknown" };
type Stored = Draft & { updatedAt: number; ticket?: string; markedAt?: number };
export type Outcome = "saved" | "not_saved" | "unknown";

export const WRITE_LIMIT = 20; // write-tool calls per person
export const WINDOW_MS = 60_000; // in any 60 seconds
export const DRAFT_TTL_MS = 24 * 60 * 60_000; // since the last change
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
  // Not awaited, so callers stay synchronous. The reply is held back until the alarm is stored.
  private expireLater(from = Date.now()) {
    void this.ctx.storage.setAlarm(from + DRAFT_TTL_MS);
  }

  /**
   * Deletes a draft left for 24 hours. It decides from the stored time, not from why it was woken,
   * so running twice, or for a schedule that a later change replaced, does no harm.
   */
  async alarm() {
    const draft = this.read();
    if (!draft) return;
    const now = Date.now();
    const due = draft.updatedAt + DRAFT_TTL_MS;
    if (now < due) return this.ctx.storage.setAlarm(due);
    const unlocksAt = (draft.markedAt ?? 0) + STALE_MS;
    if (draft.status === "submitting" && now < unlocksAt) return this.ctx.storage.setAlarm(unlocksAt);
    this.ctx.storage.kv.delete("draft");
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
    const draft: Stored = this.read() ?? { customer_email, items: [], status: "open", updatedAt: 0 };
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

    this.expireLater();
    if (draft.items.length === 0) {
      this.ctx.storage.kv.delete("draft");
      return { draft: null };
    }
    this.write({ ...draft, updatedAt: Date.now() });
    return { draft: visible(draft) };
  }

  clear(): { cleared: boolean } | { problem: string } {
    const draft = this.read();
    if (draft?.status === "submitting" && Date.now() - (draft.markedAt ?? 0) < STALE_MS) return { problem: BUSY };
    this.expireLater();
    return { cleared: this.ctx.storage.kv.delete("draft") };
  }

  /** Marks the draft as submitting before anything is written to the database. */
  beginSubmit(): { draft: Draft; ticket: string } | { problem: string } {
    const draft = this.read();
    if (!draft) return { problem: "There is no draft to submit. Build one with add_to_draft." };
    if (draft.status !== "open") return { problem: draft.status === "submitting" ? BUSY : UNSURE };
    const ticket = crypto.randomUUID();
    const now = Date.now();
    this.write({ ...draft, status: "submitting", ticket, markedAt: now, updatedAt: now });
    this.expireLater(now);
    return { draft: visible(draft), ticket };
  }

  /** The ticket stops a late report from touching a newer draft. */
  finishSubmit(ticket: string, outcome: Outcome) {
    const draft = this.read();
    if (!draft || draft.ticket !== ticket) return;
    if (outcome === "saved") this.ctx.storage.kv.delete("draft");
    else this.write({ ...visible(draft), updatedAt: draft.updatedAt, status: outcome === "not_saved" ? "open" : "unknown" });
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
