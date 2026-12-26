/**
 * Model routing.
 *
 * Jobs with very different volume and quality profiles. Routing them all
 * to one model wastes money at the bottom and quality at the top, so each job
 * names its own model and request shape here rather than at the call site.
 *
 * Every model is reached through OpenRouter, which forwards a parameter to
 * the providers that understand it and ignores it elsewhere.
 */

/**
 * OpenRouter model ids. Open-weight models only: the owner ruled out Claude
 * on 2026-12-26 over its cost. Most of that cost was reached by accident, as
 * the fallback for a writer that was refusing the request (adr-027).
 *
 * Prices per million tokens in/out, OpenRouter catalogue 2026-12-26.
 */
export const MODELS = {
  /** Writer. Compared again on 2026-12-26 with every answer its own:
   *  half the cost of Kimi K3.1 Pro and faster (adr-029). $1.40/$4.40. */
  GLM_5_4: "z-ai/glm-5.4",
  /** Second writer: when GLM 5.4 fails, and for the quote-check rewrite.
   *  Not Kimi K3.1 Pro: with thinking off it writes its thinking into the
   *  answer, 3 times in 27 on 2026-12-26 (adr-029). $0.89/$1.51. */
  DEEPSEEK_V4_PRO: "deepseek/deepseek-v4-pro",
  /** Router and small talk. Strict JSON through OpenRouter. $0.075/$0.25. */
  GLM_5_3_FLASH: "z-ai/glm-5.3-flash",
  /** Relevance judge, search planner, enrichment. $0.05/$0.24. */
  DEEPSEEK_V4_1_FLASH: "deepseek/deepseek-v4.1-flash",
} as const;

export type ModelId = (typeof MODELS)[keyof typeof MODELS];

/**
 * Models that refuse `reasoning: {enabled: false}` with HTTP 400 "Reasoning is
 * mandatory for this endpoint and cannot be disabled" (catalogue field
 * `reasoning.mandatory`, 2026-12-26). They are asked for low effort instead.
 *
 * Do not drop this as an optimisation. From 2026-12-13 to 2026-12-26 GLM 5.4
 * was the configured writer and every concise answer asked it not to reason,
 * so every one was refused and written by the fallback, then Opus 5.5. In the
 * 2026-12-12 comparison that was 19 of 19 concise answers.
 *
 * The client also learns from the 400, so a model missing here costs one
 * refused call per process rather than its whole job.
 */
export const REASONING_MANDATORY: ReadonlySet<string> = new Set([
  "z-ai/glm-5.4",
  "z-ai/glm-5.3-flash",
  "moonshotai/kimi-k3.2-flash",
]);

/**
 * Added to the output cap when a model thinks at low effort, because thinking
 * is billed and capped as output. Without it the router's 400 tokens were
 * spent before the JSON began: 7 of 30 routes came back empty on 2026-12-13.
 * Medium effort gets none: the detailed answer's 6,000 was set to include it.
 */
export const LOW_EFFORT_HEADROOM = 2_000;

/**
 * For the jobs whose text a person reads. At 1, the models' default, an
 * unlikely token is picked now and then, and in Urdu and Arabic that is a word
 * from another language: 3 of GLM 5.4's 7 such answers on 2026-12-26, for
 * example "предостав" mid-sentence (adr-030). The jobs that return JSON are
 * left as they were measured (adr-028).
 */
export const WRITING_TEMPERATURE = 0.3;

/** Reasoning depth, for models that support it. Higher costs more and thinks longer. */
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** The distinct jobs this system asks a model to do. */
export type Job =
  /** Offline, hundreds of thousands of calls, fixed output schema.
   *  The cheapest model that reliably holds the schema wins. Batch it. */
  | "enrichment"
  /** In the request path, so latency is user-visible. Step-back and HyDE are
   *  small, well-specified rewrites — no reasoning required. */
  | "query_transform"
  /** Decides what to search the library for: phrasings and exact words, in
   *  English and Arabic. Needs to know the hadith literature; what it
   *  writes is only searched with, never shown as a text. */
  | "plan"
  /** Reads each hadith found, says which ones answer the question, and what
   *  to search for next if they do not. Cheap to run, expensive to get
   *  wrong: only what it accepts reaches the writer. */
  | "reflection"
  /** Decides, before anything is searched, whether a message needs evidence
   *  at all, and writes the search phrasings if it does. In front of every
   *  answer, so it must be the fastest model there is. */
  | "route"
  /** A short reply that needs no evidence: small talk, questions about Ilmi.
   *  Fast and cheap, because the person is waiting on a sentence or two. */
  | "quick"
  /** The answer itself. Streamed, grounded, cited. */
  | "generation";

export interface JobConfig {
  /** Default OpenRouter id; `MODEL_<JOB>` replaces it in production. */
  model: ModelId;
  /**
   * Tried once when the model fails for any reason but credit. Always another
   * vendor, so one provider's outage is not both, and never Claude: a
   * fallback is still a bill (adr-027).
   */
  fallback: ModelId;
  maxTokens: number;
  /**
   * How hard to think; `null` asks for none, and a model that cannot turn it
   * off gets "low" (`REASONING_MANDATORY`). Always stated: left out, the open
   * models default to high or max.
   */
  effort: Effort | null;
  /**
   * Sampling temperature. Left out, OpenRouter uses the model's own default,
   * which is 1 for every model here. See `WRITING_TEMPERATURE`.
   */
  temperature?: number;
  /** Streaming is required for large `maxTokens` — a non-streaming request
   *  with a high cap risks an HTTP timeout before the first byte. */
  stream: boolean;
}

export const JOB_CONFIG: Record<Job, JobConfig> = {
  enrichment: {
    model: MODELS.DEEPSEEK_V4_1_FLASH,
    fallback: MODELS.GLM_5_3_FLASH,
    maxTokens: 8_000,
    effort: null,
    stream: false,
  },
  query_transform: {
    model: MODELS.GLM_5_3_FLASH,
    fallback: MODELS.DEEPSEEK_V4_1_FLASH,
    maxTokens: 1_000,
    effort: null,
    stream: false,
  },
  plan: {
    model: MODELS.DEEPSEEK_V4_1_FLASH,
    fallback: MODELS.GLM_5_3_FLASH,
    maxTokens: 800,
    // No thinking: see `reflection`.
    effort: null,
    stream: false,
  },
  reflection: {
    model: MODELS.DEEPSEEK_V4_1_FLASH,
    fallback: MODELS.GLM_5_3_FLASH,
    maxTokens: 1_000,
    // No thinking. At low effort DeepSeek spent its whole cap thinking on 13 of
    // about 43 readings and returned nothing; without it the reading was as
    // accurate and 5 times faster (eval/reports/2026-12-26-search-comparison.md).
    effort: null,
    stream: false,
  },
  route: {
    model: MODELS.GLM_5_3_FLASH,
    fallback: MODELS.DEEPSEEK_V4_1_FLASH,
    maxTokens: 400,
    effort: "low",
    stream: false,
  },
  quick: {
    model: MODELS.GLM_5_3_FLASH,
    fallback: MODELS.DEEPSEEK_V4_1_FLASH,
    maxTokens: 700,
    effort: null,
    temperature: WRITING_TEMPERATURE,
    stream: true,
  },
  /**
   * The cap is a ceiling for the job; the agent passes a smaller one per
   * depth (`DEPTH_BUDGET` in agent.ts).
   *
   * It was 16,000 for every answer. OpenRouter reserves credit for the whole
   * cap before it starts, so on 2026-12-12 a greeting was refused with HTTP
   * 402 ("you requested up to 16000 tokens, but can only afford 2523") while
   * a 6,000 cap would have gone through. Reserving a research answer's budget
   * for a one-line reply is what made the small question fail first.
   */
  generation: {
    model: MODELS.GLM_5_4,
    fallback: MODELS.DEEPSEEK_V4_PRO,
    maxTokens: 6_000,
    effort: "medium",
    temperature: WRITING_TEMPERATURE,
    stream: true,
  },
};

/** A request's own output cap, clamped to its job's ceiling. */
export function capFor(req: { job: Job; maxTokens?: number | undefined }): number {
  const ceiling = JOB_CONFIG[req.job].maxTokens;
  return req.maxTokens ? Math.min(req.maxTokens, ceiling) : ceiling;
}

