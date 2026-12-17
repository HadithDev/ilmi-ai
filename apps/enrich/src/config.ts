/**
 * Enrichment worker configuration.
 *
 * Same fail-fast discipline as the other apps: parsed once at boot, crashes on
 * a bad value. A worker that starts with half its configuration and then fails
 * on the first narration is much harder to diagnose than one that never starts
 * — and this one spends money per narration, so failing late is expensive as
 * well as confusing.
 */

import { z } from "zod";
import { ConfigError } from "@ilmi/core";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),

  /** The corpus: both the work queue and where enrichment output is recorded. */
  DATABASE_URL: z.string().min(1),
  /** Where the derived vectors go. MUST be the instance the server reads. */
  QDRANT_URL: z.string().url(),
  QDRANT_API_KEY: z.string().min(1).optional(),

  LLM_PROVIDER: z.enum(["openrouter", "anthropic"]).default("openrouter"),
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),

  /** Embedding model. Must match the store's declared vector width. */
  EMBEDDING_MODEL: z.string().min(1).default("baai/bge-m3"),



  /**
   * Narrations enriched concurrently.
   *
   * Low by design. The work is dominated by waiting on the model, so the
   * ceiling that binds is the provider's rate limit rather than local CPU —
   * and a 429 part-way through a corpus pass costs more in retries than the
   * concurrency saved. Raise it only with a measured reason.
   */
  ENRICH_CONCURRENCY: z.coerce.number().int().positive().max(16).default(4),

  /** Stop after this many narrations in one run. Unset means until done. */
  ENRICH_LIMIT: z.coerce.number().int().positive().optional(),

  /** Scope to one collection, by name. Books are ingested one at a time. */
  ENRICH_COLLECTION: z.string().min(1).optional(),

  /**
   * Scope to kitabs whose name contains this, case-insensitively.
   *
   * So a run can cover one topic — "Fasting", "Menstruation" — rather than
   * whichever narrations happen to sort first by id. Useful for getting a
   * demonstrable slice before paying for a whole collection.
   */
  ENRICH_CHAPTER: z.string().min(1).optional(),

  /**
   * Re-enrich narrations already done at the current version.
   *
   * Off by default. A version bump is the normal way to re-derive — this is
   * for the case where the version is unchanged and you still want it redone,
   * which is a deliberate act and should look like one.
   */
  ENRICH_FORCE: z.coerce.boolean().default(false),

  /**
   * Keep running: after a pass, sleep this many seconds and look again.
   *
   * Unset, the worker makes one pass and exits — the one-off book run. Set, it
   * is the long-running service that keeps Ilmi current as upstream corrects
   * text: a correction clears the narration's enrichment marker on arrival
   * (corpus/upsert.ts), and without something polling for that the new wording
   * sits in Postgres while retrieval keeps matching vectors derived from the
   * old. See adr-023.
   */
  ENRICH_LOOP_SECONDS: z.coerce.number().int().positive().optional(),

  /**
   * Leave a narration alone until it has been quiet this long. Only applied in
   * loop mode, where it defaults to 600; see `hadithNeedingEnrichment`.
   */
  ENRICH_SETTLE_SECONDS: z.coerce.number().int().nonnegative().optional(),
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
  const env = parsed.data;

  // Checked at boot rather than at the first model call, which would be after
  // the graph query and some minutes of apparent progress.
  if (env.LLM_PROVIDER === "openrouter" && !env.OPENROUTER_API_KEY) {
    throw new ConfigError("LLM_PROVIDER=openrouter requires OPENROUTER_API_KEY");
  }
  if (env.LLM_PROVIDER === "anthropic" && !env.ANTHROPIC_API_KEY) {
    throw new ConfigError("LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY");
  }

  // A loop that re-selects everything forever, or stops after N and then
  // sleeps to do N more, is a cost incident rather than a configuration.
  if (env.ENRICH_LOOP_SECONDS && env.ENRICH_FORCE) {
    throw new ConfigError("ENRICH_LOOP_SECONDS cannot be combined with ENRICH_FORCE");
  }
  if (env.ENRICH_LOOP_SECONDS && env.ENRICH_LIMIT) {
    throw new ConfigError("ENRICH_LOOP_SECONDS cannot be combined with ENRICH_LIMIT");
  }

  // Embeddings always go through OpenRouter today — it is the only adapter.
  if (!env.OPENROUTER_API_KEY) {
    throw new ConfigError(
      "OPENROUTER_API_KEY is required for embeddings regardless of LLM_PROVIDER",
    );
  }

  return env;
}
