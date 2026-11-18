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
import { sql } from "drizzle-orm";
import type { AppEnv } from "../app.ts";

/** Cheapest statement that proves a connection can round-trip. */
const sqlOne = sql`SELECT 1`;

export const health = new Hono<AppEnv>();

health.get("/health", (c) => c.json({ status: "ok" }));

health.get("/ready", async (c) => {
  const { db, vectors } = c.get("container");

  const checks: Record<string, "ok" | "failed" | "empty"> = {};

  try {
    await db.execute(sqlOne);
    checks.corpus = "ok";
  } catch {
    checks.corpus = "failed";
  }

  // NOT merely "is Qdrant reachable". An empty vector store answers every
  // question with no matches, the agent correctly refuses for want of
  // evidence, and every reachability check passes — a fluent, plausible,
  // completely wrong "I have no verified sources on this", at 200 OK, with
  // nothing anywhere reporting a problem. That is this system's documented
  // failure class, and readiness is the one place it can be caught.
  try {
    const count = await vectors.count();
    checks.vectors = count > 0 ? "ok" : "empty";
  } catch {
    checks.vectors = "failed";
  }

  const ready = Object.values(checks).every((state) => state === "ok");
  return c.json({ status: ready ? "ready" : "degraded", checks }, ready ? 200 : 503);
});
