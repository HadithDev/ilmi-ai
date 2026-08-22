/**
 * Authentication.
 *
 * Opaque server-side sessions in an httpOnly cookie. Not JWTs: a session that
 * needs revoking — a shared laptop, a reported account — can be deleted here
 * and is immediately dead, which a self-contained token cannot manage without
 * building the revocation list this table already is.
 */

import { and, eq, gt, lt } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { sessions, users, type User } from "../db/schema.ts";
import { ValidationError } from "../errors.ts";

/** Sessions last two weeks. Long enough not to nag, short enough to bound a
 *  forgotten sign-in on a borrowed device. */
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export const SESSION_COOKIE = "ilmi_session";

/**
 * Hash a session token for storage.
 *
 * SHA-256 rather than a password hash: the token is 256 bits of CSPRNG output,
 * so it has no guessable structure for a slow hash to protect. Storing the
 * hash means a database leak does not hand over live sessions.
 */
async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Buffer.from(digest).toString("hex");
}

/** Normalise an email so uniqueness is real rather than defeated by case. */
export const normaliseEmail = (email: string): string => email.trim().toLowerCase();

export interface AuthedUser {
  id: string;
  email: string;
  displayName: string | null;
  language: string;
}

const toAuthed = (user: User): AuthedUser => ({
  id: user.id,
  email: user.email,
  displayName: user.displayName,
  language: user.language,
});

/**
 * Verify credentials and open a session.
 *
 * Returns null for a bad email *and* a bad password, without distinguishing
 * them — telling an attacker which half was wrong turns a login form into an
 * account enumeration oracle.
 */
export async function login(
  db: Database,
  email: string,
  password: string,
): Promise<{ token: string; user: AuthedUser } | null> {
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, normaliseEmail(email)))
    .limit(1);

  if (!user || !user.isActive) {
    // Hash anyway so a missing account and a wrong password take the same
    // time. Without this the response latency leaks which emails exist.
    await Bun.password.hash(password);
    return null;
  }

  if (!(await Bun.password.verify(password, user.passwordHash))) return null;

  const token = crypto.randomUUID() + crypto.randomUUID();
  await db.insert(sessions).values({
    userId: user.id,
    tokenHash: await hashToken(token),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });

  return { token, user: toAuthed(user) };
}

/** Resolve a session token to its user, or null if absent or expired. */
export async function resolveSession(db: Database, token: string): Promise<AuthedUser | null> {
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, await hashToken(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);

  if (!row || !row.user.isActive) return null;
  return toAuthed(row.user);
}

/** End one session. Signing out must actually revoke, not just drop the cookie. */
export async function logout(db: Database, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, await hashToken(token)));
}

/** Remove expired rows. Harmless to run often; expiry is enforced at read
 *  time regardless, so this is housekeeping rather than a security control. */
export async function pruneSessions(db: Database): Promise<number> {
  const removed = await db.delete(sessions).where(lt(sessions.expiresAt, new Date())).returning();
  return removed.length;
}

/**
 * Create an account.
 *
 * There is no public sign-up route. Accounts are made by the seed script or by
 * an operator, because opening registration on a religious answering service
 * is a product decision with moderation consequences, not a default.
 */
export async function createUser(
  db: Database,
  input: { email: string; password: string; displayName?: string; language?: string },
): Promise<AuthedUser> {
  if (input.password.length < 12) {
    throw new ValidationError("Password must be at least 12 characters");
  }

  const [user] = await db
    .insert(users)
    .values({
      email: normaliseEmail(input.email),
      passwordHash: await Bun.password.hash(input.password),
      displayName: input.displayName ?? null,
      language: input.language ?? "en",
    })
    .returning();

  if (!user) throw new Error("Failed to create user");
  return toAuthed(user);
}
