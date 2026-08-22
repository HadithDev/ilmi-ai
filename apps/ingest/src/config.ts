/**
 * Ingest worker configuration.
 *
 * Same fail-fast discipline as the server: parsed once at boot, crashes on a
 * bad value. A worker that starts with half its configuration and then fails
 * on the first job is much harder to diagnose than one that never starts.
 */

import { z } from "zod";
import { ConfigError } from "@ilmi/core";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),

  NEO4J_URI: z.string().min(1),
  NEO4J_USER: z.string().min(1),
  NEO4J_PASSWORD: z.string().min(1),

  ANTHROPIC_API_KEY: z.string().min(1),

  REDIS_HOST: z.string().min(1),
  REDIS_PORT: z.coerce.number().int().positive().default(6379),

  /**
   * How many events are processed at once.
   *
   * Low by design. Enrichment is dominated by waiting on the model, not by
   * local CPU — and the ceiling that actually binds is the graph's write
   * throughput, since concurrent writers to the same Hadith node serialise
   * anyway. Raising this trades contention for no extra throughput.
   */
  INGEST_CONCURRENCY: z.coerce.number().int().positive().max(20).default(4),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new ConfigError(`Invalid environment configuration:\n${problems}`);
  }
  return parsed.data;
}

/**
 * Queue name.
 *
 * Prefixed because Redis is shared with the upstream system's BullMQ queues.
 * Without the prefix the two applications' key spaces overlap, and the first
 * symptom is one system's workers silently consuming the other's jobs.
 */
export const INGEST_QUEUE = "ingest";

/**
 * Key namespace.
 *
 * Redis may be shared with the upstream system's BullMQ queues, so this
 * application namespaces its keys. The namespace belongs here rather than in
 * the queue name — BullMQ builds keys as `{prefix}:{name}:...` and rejects a
 * name containing a colon outright.
 */
export const QUEUE_PREFIX = "ilmi";
