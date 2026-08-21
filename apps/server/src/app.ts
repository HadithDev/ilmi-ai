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
import { errorHandler } from "./middleware/error.ts";
import { registerRoutes } from "./routes/index.ts";
import type { Container } from "./container.ts";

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
      origin: (origin) => origin,
      allowHeaders: ["Content-Type", "Authorization", "x-request-id"],
      allowMethods: ["GET", "POST", "OPTIONS"],
      credentials: true,
    }),
  );

  registerRoutes(app);

  app.onError(errorHandler);
  app.notFound((c) => c.json({ error: { code: "not_found", message: "No such route" } }, 404));

  return app;
}

export type App = ReturnType<typeof createApp>;
