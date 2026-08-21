/**
 * Route registration.
 *
 * One place listing every path the server serves. Worth keeping flat and
 * boring — when someone asks "what does this service expose?", this file is
 * the answer.
 */

import type { Hono } from "hono";
import type { AppEnv } from "../app.ts";
import { health } from "./health.ts";
import { ask } from "./ask.ts";
import { telegram } from "../channels/telegram.ts";

export function registerRoutes(app: Hono<AppEnv>): void {
  // Operational endpoints, unauthenticated and unversioned.
  app.route("/", health);

  // The product API. Versioned from the first commit: external consumers are
  // an explicit goal, and retrofitting a version prefix once integrations
  // exist means breaking them.
  app.route("/v1", ask);

  // Channel webhooks. Each verifies its own provider signature.
  app.route("/channels/telegram", telegram);
}
