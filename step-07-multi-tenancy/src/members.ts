// Decisions about who may join and who may be removed. Pure: no database, so they are tested without one.
import { hasRole } from "./tenant";

type Invitation = { status: string; expiresAt: string | number | Date; email: string } | null;
type Person = { email: string; emailVerified: boolean };

/** One plain refusal text, so a failed attempt never reveals which address was invited. */
export const NOT_FOR_YOU = "This invitation cannot be accepted by this account. Ask the person who invited you to check the email address.";

/** An invitation is accepted only by a signed-in user whose verified email matches it. The server sends no email, so the link alone proves nothing. */
export function decideAccept(invitation: Invitation, user: Person, now: Date): { ok: true } | { ok: false; reason: string } {
  if (!invitation || invitation.status !== "pending") return { ok: false, reason: "This invitation is no longer open." };
  if (new Date(invitation.expiresAt).getTime() <= now.getTime()) return { ok: false, reason: "This invitation has expired. Ask for a new one." };
  if (user.emailVerified !== true) return { ok: false, reason: NOT_FOR_YOU };
  // Exact match apart from capital letters. Aliases (such as Gmail dots) are not treated as the same address.
  if (invitation.email.trim().toLowerCase() !== user.email.trim().toLowerCase()) return { ok: false, reason: NOT_FOR_YOU };
  return { ok: true };
}

/** Returns why this person may not be removed, or null. Nobody removes themselves, and a company keeps at least one admin. */
export function removalBlocked(caller: { userId: string }, target: { userId: string; role: string }, members: { role: string }[]): string | null {
  if (target.userId === caller.userId) return "You cannot remove yourself. Ask another admin, or make someone else an admin first.";
  const admins = members.filter((member) => hasRole(member, "admin", "owner")).length;
  if (hasRole(target, "admin", "owner") && admins <= 1) return "That person is the company's only admin. Make someone else an admin first.";
  return null;
}
