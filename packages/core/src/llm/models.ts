/**
 * Model routing.
 *
 * Four jobs with very different volume and quality profiles. Routing them all
 * to one model wastes money at the bottom and quality at the top, so each job
 * names its own model and request shape here rather than at the call site.
 *
 * The per-model capability flags matter: request parameters are not uniform
 * across the family, and sending an unsupported one is a 400, not a warning.
 */

/** Models this system uses. Add a model here before using it anywhere. */
export const MODELS = {
  /** Frontier reasoning. Adaptive thinking and effort control. */
  OPUS_5: "claude-opus-5",
  /** Fast and cheap. No adaptive thinking, no effort parameter. */
  HAIKU_4_5: "claude-haiku-4-5",
} as const;

export type ModelId = (typeof MODELS)[keyof typeof MODELS];

/**
 * What each model accepts.
 *
 * `claude-haiku-4-5` predates adaptive thinking and the effort parameter —
 * sending either is rejected. Encoding this as data means the request builder
 * can strip unsupported fields instead of every caller having to remember.
 */
export const MODEL_CAPABILITIES: Record<ModelId, { adaptiveThinking: boolean; effort: boolean }> = {
  [MODELS.OPUS_5]: { adaptiveThinking: true, effort: true },
  [MODELS.HAIKU_4_5]: { adaptiveThinking: false, effort: false },
};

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
  /** Decides whether the gathered evidence answers the question. Cheap to
   *  run, expensive to get wrong: a false "sufficient" ends the loop early. */
  | "reflection"
  /** The answer itself. Streamed, grounded, cited. */
  | "generation";

export interface JobConfig {
  model: ModelId;
  maxTokens: number;
  /** Omitted for models that reject it. */
  effort?: Effort;
  /** Streaming is required for large `maxTokens` — a non-streaming request
   *  with a high cap risks an HTTP timeout before the first byte. */
  stream: boolean;
}

export const JOB_CONFIG: Record<Job, JobConfig> = {
  enrichment: {
    model: MODELS.HAIKU_4_5,
    maxTokens: 8_000,
    stream: false,
  },
  query_transform: {
    model: MODELS.HAIKU_4_5,
    maxTokens: 1_000,
    stream: false,
  },
  reflection: {
    model: MODELS.HAIKU_4_5,
    maxTokens: 1_000,
    stream: false,
  },
  generation: {
    model: MODELS.OPUS_5,
    maxTokens: 16_000,
    effort: "high",
    stream: true,
  },
};

/**
 * Effort for a generation request, scaled by how much interpretation the
 * answer carries. Citing retrieved ahadith needs far less reasoning than
 * laying out religious context for a described situation.
 */
export function effortForMode(mode: "cite" | "explain" | "context"): Effort {
  switch (mode) {
    case "cite":
      return "low";
    case "explain":
      return "medium";
    case "context":
      return "high";
  }
}
