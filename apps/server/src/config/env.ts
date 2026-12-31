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

  // ── Models ───────────────────────────────────────────────────────────────
  /**
   * Which provider serves model calls. See `core/llm/provider.ts`.
   *
   * Defaults to OpenRouter: it serves chat AND embeddings on one credential,
   * which is the whole reason it was chosen, and it is the key that actually
   * exists in this account.
   */
  /**
   * Accepted only as `openrouter`, the one provider since Claude was removed
   * (adr-027). Kept as a field because live task definitions set it, and a
   * value of `anthropic` should refuse to boot rather than be ignored.
   */
  LLM_PROVIDER: z.literal("openrouter").default("openrouter"),
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  /**
   * Embedding model for queries.
   *
   * MUST match the model that produced the stored vectors. Changing it without
   * re-embedding the corpus makes every similarity score meaningless, and
   * nothing errors — retrieval just returns the wrong narrations.
   */
  EMBEDDING_MODEL: z.string().min(1).default("baai/bge-m3"),

  /**
   * Qdrant, which holds every vector.
   *
   * ⚠️ Pointing this at an empty or wrong instance is SILENT: an empty store
   * returns no matches, the agent correctly refuses for want of evidence, and
   * every health check passes. `/ready` therefore asserts a non-zero count
   * rather than merely reaching the service.
   */
  QDRANT_URL: z.string().url(),
  QDRANT_API_KEY: z.string().min(1).optional(),

  /**
   * Whether retrieved candidates are reordered by a cross-encoder.
   *
   * Defaults to OFF. Reranking adds a paid network call to the critical path
   * and changes which evidence reaches an answer, so it is switched on
   * deliberately — and ideally measured against a gold set first. Note that
   * the gold set is currently four placeholder entries whose metric REWARDS an
   * empty expectation list, so a before/after number from it today would mean
   * nothing.
   */
  /**
   * OpenRouter model id per job, replacing its default in `JOB_CONFIG`
   * (adr-018). Unset keeps the default. A failing model falls back to the
   * job's open fallback model for that call and logs a warning, so a typo
   * degrades rather than breaks. Written by the deploy from
   * infra/ecs/models.json (adr-019).
   *
   *   MODEL_ROUTE       the router: chat / general / evidence, as JSON
   *   MODEL_QUICK       small-talk replies and the no-evidence reply
   *   MODEL_PLAN        what to search the library for
   *   MODEL_REFLECTION  reads each hadith found and says which ones answer
   *   MODEL_GENERATION  the answer writer, sourced and general
   */
  MODEL_ROUTE: z.string().min(1).optional(),
  MODEL_QUICK: z.string().min(1).optional(),
  MODEL_PLAN: z.string().min(1).optional(),
  MODEL_REFLECTION: z.string().min(1).optional(),
  MODEL_GENERATION: z.string().min(1).optional(),
  /**
   * Extra rounds of search a DETAILED answer may take, each aimed at what the
   * last one left open. 0 means the default of two. A concise answer may take
   * one, whatever this says.
   *
   * Capped low on purpose. An uncapped loop is how one question costs twenty
   * dollars, and the marginal round is worth progressively less: if two
   * rounds have not found the evidence, the corpus usually does not contain
   * it, and saying so is a correct answer.
   */
  RETRIEVAL_ROUNDS: z.coerce.number().int().min(0).max(4).default(0),
  RERANK_PROVIDER: z.enum(["none", "openrouter"]).default("none"),
  /** Overridable so a cheaper or self-hosted model can be tried without a deploy. */
  RERANK_MODEL: z.string().min(1).optional(),

  /**
   * Directory holding the built browser client, served from this origin.
   *
   * Relative to the working directory. The default matches where the
   * Dockerfile puts `apps/web`'s build output; absent in development, where
   * Vite serves the client and proxies `/v1` here, and the mount is then
   * skipped rather than failing. See `web.ts`.
   */
  WEB_ROOT: z.string().min(1).default("./public"),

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

  /**
   * The `secret_token` given to Telegram's `setWebhook`, echoed back on every
   * webhook call. Absent means the webhook answers 401 to everything.
   *
   * Separate from the bot token because Telegram only accepts
   * `[A-Za-z0-9_-]{1,256}` here and the bot token contains a colon — so the
   * bot token cannot be used, and this is validated at boot rather than
   * discovered when `setWebhook` refuses it.
   */
  TELEGRAM_WEBHOOK_SECRET: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,256}$/, "Telegram accepts only A-Z, a-z, 0-9, _ and -")
    .optional(),

  /**
   * Who the Telegram bot answers: `public` (anyone, in a private chat) or
   * `allowlist` (only `TELEGRAM_ALLOWED_USERS`). Defaults to `allowlist`, so a
   * new environment with a token but no decision does not open a paid
   * endpoint to everyone; exact strings only, anything else fails boot.
   */
  TELEGRAM_ACCESS: z.enum(["allowlist", "public"]).default("allowlist"),

  /**
   * Telegram user ids allowed to ask when `TELEGRAM_ACCESS=allowlist`,
   * comma-separated. Empty means nobody. Ignored when public.
   */
  TELEGRAM_ALLOWED_USERS: z.string().optional(),

  /**
   * Tokens the whole Telegram channel may spend per UTC day, across every user.
   *
   * The per-user allowance does not bound a public bot: a new Telegram account
   * takes a minute and arrives with a fresh allowance. This bounds the bill.
   * 3,000,000 is about fifty users' full allowance; an opening position, not a
   * tuned number.
   */
  TELEGRAM_CHANNEL_DAILY_TOKENS: z.coerce.number().int().positive().default(3_000_000),

  /** Daily token allowance per Telegram user. Same ledger and reasoning as Muslim Tube's. */
  TELEGRAM_DAILY_TOKENS: z.coerce.number().int().positive().default(60_000),

  /**
   * Shared secret Muslim Tube presents on every server-to-server call.
   *
   * Optional, and absent means the channel is off: `/channels/muslimtube/*`
   * answers 401 to everyone. That is the right default for a new environment —
   * the alternative, treating "no key configured" as "no key required", turns
   * a forgotten secret into an open door onto other people's conversations.
   */
  MUSLIMTUBE_CHANNEL_KEY: z.string().optional(),

  /**
   * Daily token allowance per Muslim Tube user.
   *
   * Tokens, not questions: a one-line question and a three-paragraph
   * situation with six narrations retrieved differ by more than an order of
   * magnitude, and an allowance counted in questions charges them the same.
   *
   * 100,000 is roughly twenty `explain` answers at today's prompt sizes,
   * measured against the fixture corpus. It opened at 60,000, went to
   * 400,000 on 2026-12-13 and was capped at 100,000 on 2026-12-17 — the
   * operator's call, holding the per-reader bill down while keeping the
   * limit well clear of a reader who is still working out what the thing is
   * for. A product decision, not a measured ceiling: revise it against real
   * traffic and real spend.
   */
  MUSLIMTUBE_DAILY_TOKENS: z.coerce.number().int().positive().default(100_000),

  /**
   * Daily token allowance per Muslim Tube Plus reader — one Muslim Tube marks
   * with `X-Ilmi-Plan: plus` (ADR-031).
   *
   * 500,000 is the operator's choice when Plus was priced at $4.99 a month
   * (2026-12-31). At the measured ~$0.005 per answer, a reader who spends all
   * of it every day costs roughly what they pay, so raise it with care. Admins are sent as `unlimited` and read no number at
   * all; a reader with no plan header reads `MUSLIMTUBE_DAILY_TOKENS`.
   */
  MUSLIMTUBE_PLUS_DAILY_TOKENS: z.coerce.number().int().positive().default(500_000),
});

/**
 * `OPENROUTER_API_KEY` is optional in the schema and required in the type.
 *
 * Deliberate: Zod reports a missing field as one line in a list of issues,
 * whereas `assertProviderKey` explains *why* this key is needed. So the schema stays permissive to keep the
 * better message, and `loadEnv` — which cannot return without passing that
 * check — narrows the type for every consumer. Without this, `container.ts`
 * needed a non-null assertion, and an assertion is exactly the thing that
 * stops being true when someone edits the check.
 */
export type Env = Omit<z.infer<typeof EnvSchema>, "OPENROUTER_API_KEY"> & {
  OPENROUTER_API_KEY: string;
};

/**
 * The selected provider must have a key.
 *
 * Checked here rather than at the call site because a model client that
 * constructs happily and throws on a user's first question is far harder to
 * diagnose than a deployment that refuses to start. This was a real gap: the
 * provider port was written and tested and nothing used it, so
 * `OPENROUTER_API_KEY` was present in the secret and read by nothing.
 */
function assertProviderKey(env: { OPENROUTER_API_KEY?: string | undefined }): void {
  // Every model call and every embedding goes through OpenRouter.
  if (!env.OPENROUTER_API_KEY) {
    throw new ConfigError(
      "OPENROUTER_API_KEY is required — it serves every model call and the " +
        "embeddings, which have no other adapter.",
    );
  }
}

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

  // Narrows OPENROUTER_API_KEY to `string`; see the note on `Env`.
  assertProviderKey(env);

  return env as Env;
}
