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

  return parsed.data;
}
