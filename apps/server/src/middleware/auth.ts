/**
 * Session authentication.
 *
 * Resolves the session cookie on every request and attaches the user, then
 * `requireAuth` gates the routes that need one. Split in two so a route can
 * know who is asking without demanding that anyone is — the public site and
 * the external API both have unauthenticated paths.
 */

import { getCookie } from "hono/cookie";
import type { MiddlewareHandler } from "hono";
import { SESSION_COOKIE, resolveSession, type AuthedUser } from "@ilmi/core";
import type { AppEnv } from "../app.ts";

/** Attach the user if a valid session cookie is present. Never rejects. */
export const withSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    const { db } = c.get("container");
    // A failed lookup is an anonymous request, not an error — an expired
    // cookie is the normal end of a session, not something to shout about.
    c.set("user", (await resolveSession(db, token)) ?? null);
  } else {
    c.set("user", null);
  }
  await next();
};

/** Reject anything without a session. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("user")) {
    return c.json({ error: { code: "unauthenticated", message: "Sign in to continue" } }, 401);
  }
  await next();
};

/** Narrow the user for handlers that ran behind `requireAuth`. */
export function currentUser(c: { get: (k: "user") => AuthedUser | null }): AuthedUser {
  const user = c.get("user");
  if (!user) throw new Error("currentUser called on an unauthenticated route");
  return user;
}
