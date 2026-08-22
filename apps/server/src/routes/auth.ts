/**
 * Sign in, sign out, and who am I.
 *
 * There is no registration route. Accounts are created by the seed script or
 * an operator — opening public sign-up on a religious answering service is a
 * product decision with moderation consequences, not a default.
 */

import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { SESSION_COOKIE, ValidationError, login, logout } from "@ilmi/core";
import type { AppEnv } from "../app.ts";

export const auth = new Hono<AppEnv>();

const Credentials = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

/** Cookie options. httpOnly so script cannot read the token; sameSite lax so
 *  a normal navigation keeps the session but a cross-site POST does not. */
function cookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    secure,
    sameSite: "Lax" as const,
    path: "/",
    maxAge: 14 * 24 * 60 * 60,
  };
}

auth.post("/auth/login", async (c) => {
  const parsed = Credentials.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ValidationError("Email and password are required");

  const { db, env } = c.get("container");
  const result = await login(db, parsed.data.email, parsed.data.password);

  if (!result) {
    // One message for both a missing account and a wrong password. Telling
    // them apart turns this into an account enumeration oracle.
    return c.json(
      { error: { code: "invalid_credentials", message: "Email or password is incorrect" } },
      401,
    );
  }

  setCookie(c, SESSION_COOKIE, result.token, cookieOptions(env.NODE_ENV === "production"));
  return c.json({ user: result.user });
});

auth.post("/auth/logout", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    // Revoke server-side as well as clearing the cookie. Dropping the cookie
    // alone leaves a token that still works if it was captured.
    await logout(c.get("container").db, token);
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

auth.get("/auth/me", (c) => {
  const user = c.get("user");
  if (!user) return c.json({ user: null }, 401);
  return c.json({ user });
});
