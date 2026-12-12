/**
 * Application assembly.
 *
 * Deliberately separate from `index.ts`, which binds a port. A test can build
 * the app with a fake container and drive it through `app.request(...)` with
 * no socket involved — which is what keeps route tests fast enough to run on
 * every change.
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import { requestId } from "./middleware/request-id.ts";
import { withSession } from "./middleware/auth.ts";
import { errorHandler } from "./middleware/error.ts";
import { registerRoutes } from "./routes/index.ts";
import { mountWebClient } from "./web.ts";
import type { Container } from "./container.ts";
import type { AuthedUser, ConversationOwner } from "@ilmi/core";

/**
 * Values available on every request context.
 *
 * Typed centrally so `c.get("container")` is checked rather than `any` — the
 * alternative is a runtime surprise in whichever handler was written last.
 */
export interface AppEnv {
  Variables: {
    requestId: string;
    container: Container;
    /** Null on anonymous requests. `requireAuth` narrows it for guarded routes. */
    user: AuthedUser | null;
    /**
     * Who a channel adapter is acting for, set by that adapter's own guard.
     *
     * Separate from `user` on purpose. A channel subject is not an Ilmi
     * account and must never be mistaken for one — if both lived in `user`, a
     * route that only meant to serve signed-in people would quietly start
     * serving channel traffic too.
     */
    channelOwner: ConversationOwner | null;
  };
}

export function createApp(container: Container) {
  const app = new Hono<AppEnv>();

  // Order matters. Request ids come first so every later log line and error
  // response can carry one.
  app.use("*", requestId);

  app.use("*", async (c, next) => {
    c.set("container", container);
    await next();
  });

  // The browser clients are served from their own origins, so the API is
  // genuinely cross-origin. Origins come from configuration rather than a
  // wildcard: the API will carry credentials, and `*` cannot be narrowed
  // later without breaking whoever came to depend on it.
  app.use(
    "/v1/*",
    cors({
      // Reflected rather than wildcarded because the API carries session
      // cookies, and `*` is invalid with credentials. In production this
      // should be an allow-list of the two frontend origins.
      origin: (origin) => origin,
      allowHeaders: ["Content-Type", "Authorization", "x-request-id"],
      allowMethods: ["GET", "POST", "OPTIONS"],
      credentials: true,
    }),
  );

  // Resolve the session before routing, so any handler can ask who is
  // making the request even when it does not require an answer.
  app.use("*", withSession);

  registerRoutes(app);

  // After the API routes, so a matched route always wins, and before
  // `notFound`, which the static handler's `/*` would otherwise never reach.
  // Absent in development — see `web.ts`.
  mountWebClient(app, container.env.WEB_ROOT);

  app.onError(errorHandler);
  app.notFound((c) => c.json({ error: { code: "not_found", message: "No such route" } }, 404));

  return app;
}

export type App = ReturnType<typeof createApp>;
