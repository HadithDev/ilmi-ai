/**
 * Environment configuration.
 *
 * Parsed and validated once at boot. A missing or malformed value crashes the
 * process immediately with a readable message, rather than surfacing as an
 * undefined at 3am on the first request that happens to need it.
 *
 * On ECS these arrive from the task definition: plain values in `environment`,
 * credentials in `secrets` pointing at Secrets Manager. There is no `.env`
 * file in any deployed environment.
 */

import { z } from "zod";
import { ConfigError } from "@ilmi/core";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),

  // ── Neo4j ────────────────────────────────────────────────────────────────
  // Addressed by private DNS rather than IP. The upstream system hardcodes
  // its Redis IP in every task definition, which means replacing that box
  // requires editing all of them; not repeating that here.
  NEO4J_URI: z.string().min(1),
  NEO4J_USER: z.string().min(1),
  NEO4J_PASSWORD: z.string().min(1),

  // ── Models ───────────────────────────────────────────────────────────────
  ANTHROPIC_API_KEY: z.string().min(1),

  // ── Postgres (conversations, feedback — not hadith data) ─────────────────
  DATABASE_URL: z.string().min(1),

  // ── Sessions ─────────────────────────────────────────────────────────────
  // Not currently used to sign anything — sessions are opaque random tokens
  // stored server-side — but required so an environment cannot reach
  // production without one configured, ahead of any signed cookie being added.
  SESSION_SECRET: z.string().min(32),

  /**
   * Serve fixture answers instead of running the agent.
   *
   * Retrieval is not built, so without this the interface cannot be exercised
   * at all. Refused outright in production: a canned answer to a religious
   * question must never reach a user.
   */
  ILMI_FIXTURE_AGENT: z
    .string()
    .optional()
    .transform((value) => value === "true"),

  // ── Channels ─────────────────────────────────────────────────────────────
  // Optional: a channel is simply unavailable if its token is absent, which
  // is the correct behaviour in development.
  TELEGRAM_BOT_TOKEN: z.string().optional(),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);

  if (!parsed.success) {
    // Report every problem at once. Fixing configuration one restart at a
    // time is miserable, especially against a remote task definition.
    const problems = parsed.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new ConfigError(`Invalid environment configuration:\n${problems}`);
  }

  const env = parsed.data;

  // Belt and braces. The fixture agent refuses to construct in production on
  // its own, but failing here means the mistake surfaces at boot with a clear
  // message rather than on the first question somebody asks.
  if (env.NODE_ENV === "production" && env.ILMI_FIXTURE_AGENT) {
    throw new ConfigError("ILMI_FIXTURE_AGENT cannot be enabled in production");
  }

  return env;
}
