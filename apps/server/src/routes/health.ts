/**
 * Health checks.
 *
 * Two distinct questions, deliberately kept apart:
 *
 *   /health  — is this process alive? Cheap, no dependencies. This is what
 *              the ALB target group polls, and it must not fail because the
 *              graph is briefly unreachable — otherwise a database blip
 *              deregisters every task and turns a degradation into an outage.
 *
 *   /ready   — can this process actually serve traffic? Checks dependencies.
 *              For humans and deploy verification, not for the load balancer.
 */

import { Hono } from "hono";
import type { AppEnv } from "../app.ts";

export const health = new Hono<AppEnv>();

health.get("/health", (c) => c.json({ status: "ok" }));

health.get("/ready", async (c) => {
  const { graph } = c.get("container");

  const checks: Record<string, "ok" | "failed"> = {};
  try {
    await graph.ping();
    checks.graph = "ok";
  } catch {
    checks.graph = "failed";
  }

  const ready = Object.values(checks).every((state) => state === "ok");
  return c.json({ status: ready ? "ready" : "degraded", checks }, ready ? 200 : 503);
});
