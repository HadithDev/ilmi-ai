/**
 * Route registration.
 *
 * One place listing every path the server serves. Worth keeping flat and
 * boring — when someone asks "what does this service expose?", this file is
 * the answer.
 */

import type { Hono } from "hono";
import type { AppEnv } from "../app.ts";
import { requireAuth } from "../middleware/auth.ts";
import { health } from "./health.ts";
import { auth } from "./auth.ts";
import { ask } from "./ask.ts";
import { conversations } from "./conversations.ts";
import { library } from "./library.ts";
import { telegram } from "../channels/telegram.ts";
import { muslimtube } from "../channels/muslimtube.ts";

export function registerRoutes(app: Hono<AppEnv>): void {
  // Operational endpoints, unauthenticated and unversioned.
  app.route("/", health);

  // Sign-in is necessarily reachable without a session.
  app.route("/v1", auth);

  // So is the library. See the note in library.ts: gating the basis for every
  // answer behind a login inverts the point of publishing it.
  app.route("/v1", library);

  // Everything else requires one. Applied as a prefix guard rather than
  // per-route, so a new route is protected by default — forgetting to add a
  // guard is a much easier mistake than forgetting to remove one.
  app.use("/v1/ask", requireAuth);
  app.use("/v1/ask/*", requireAuth);
  app.use("/v1/conversations", requireAuth);
  app.use("/v1/conversations/*", requireAuth);

  app.route("/v1", ask);
  app.route("/v1", conversations);

  // Channel webhooks and server-to-server channels verify their own
  // credential instead, so they sit outside the `/v1` session guards.
  app.route("/channels/telegram", telegram);
  app.route("/channels/muslimtube", muslimtube);
}
