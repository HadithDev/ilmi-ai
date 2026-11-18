/**
 * OpenRouter embeddings.
 *
 * `POST /api/v1/embeddings`, OpenAI-shaped, same bearer key as chat — which is
 * the reason this provider was chosen over a dedicated embedding vendor: one
 * key, one bill, one place to change provider.
 *
 * Verified live on 2026-11-15 against `baai/bge-m3`:
 *   • returns exactly 1024 dimensions, matching the graph's declared constant
 *   • $0.01 per million tokens — so embedding 300,000 narrations across every
 *     vector kind is single-digit dollars, and vector count is not worth
 *     economising on
 *   • cross-lingual alignment is real, not theoretical: the English of a
 *     narration against the Arabic of that same narration scored 0.829 cosine,
 *     while an unrelated Urdu sentence scored 0.505
 *
 * That last measurement is the one the whole retrieval design rests on. One
 * shared space for Arabic, Urdu and English is what lets an Urdu question
 * match an Arabic matn at all.
 */

import { VECTOR_DIMENSIONS } from "../vectors/dimensions.ts";
import { EmbeddingError, type EmbedOptions, type EmbeddingProvider } from "./types.ts";

const ENDPOINT = "https://openrouter.ai/api/v1/embeddings";

/**
 * `bge-m3`: 1024 dimensions, 8192 tokens, 100+ languages with focused tuning
 * on 30 that includes Urdu. Open-weight, so a self-hosted deployment keeps
 * every stored vector valid.
 */
export const DEFAULT_EMBEDDING_MODEL = "baai/bge-m3";
/**
 * Re-exported, not redefined.
 *
 * This used to be its own `= 1024` beside a comment saying it must equal the
 * store's width. Nothing checked, so a model change would have produced an
 * index of mixed widths where cosine distance is noise and nothing errors.
 */
export const BGE_M3_DIMENSIONS = VECTOR_DIMENSIONS;

/**
 * Texts per request.
 *
 * Bounded by payload size rather than by the API: a batch of narrations with
 * their generated questions is a few hundred kilobytes at 64, and a failed
 * request costs the whole batch. Large enough to amortise the round trip,
 * small enough that a retry is cheap.
 */
const DEFAULT_MAX_BATCH = 64;

export interface OpenRouterEmbeddingConfig {
  apiKey: string;
  model?: string;
  dimensions?: number;
  maxBatch?: number;
  /** Retries for transient failures. Does not apply to a 4xx. */
  maxRetries?: number;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
}

interface EmbeddingResponse {
  data?: { embedding?: unknown; index?: number }[];
  model?: string;
  usage?: { prompt_tokens?: number; total_tokens?: number; cost?: number };
  error?: { message?: string; code?: unknown };
}

export function createOpenRouterEmbeddings(
  config: OpenRouterEmbeddingConfig,
): EmbeddingProvider {
  const model = config.model ?? DEFAULT_EMBEDDING_MODEL;
  const dimensions = config.dimensions ?? BGE_M3_DIMENSIONS;
  const maxBatch = config.maxBatch ?? DEFAULT_MAX_BATCH;
  const maxRetries = config.maxRetries ?? 3;
  const doFetch = config.fetchImpl ?? fetch;

  if (!config.apiKey) {
    throw new EmbeddingError(
      "OPENROUTER_API_KEY is required to embed. It is absent, so nothing would " +
        "be embedded and retrieval would return no rows — which looks exactly " +
        "like an empty corpus. Failing at construction instead.",
    );
  }

  async function request(texts: readonly string[], options: EmbedOptions): Promise<number[][]> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      let response: Response;
      try {
        response = await doFetch(ENDPOINT, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            input: texts,
            // Stated rather than left to the provider's default, so the
            // query/document asymmetry is visible in the request.
            input_type: options.role === "query" ? "search_query" : "search_document",
            encoding_format: "float",
          }),
        });
      } catch (cause) {
        // Network-level failure. Worth retrying.
        lastError = cause;
        if (attempt < maxRetries) {
          await sleep(backoffMs(attempt));
          continue;
        }
        throw new EmbeddingError(`embedding request failed after ${attempt + 1} attempts`, cause);
      }

      if (response.status === 429 || response.status >= 500) {
        lastError = `HTTP ${response.status}`;
        if (attempt < maxRetries) {
          await sleep(backoffMs(attempt));
          continue;
        }
      }

      if (!response.ok) {
        // A 4xx will not succeed on retry — a bad key, an unknown model, a
        // malformed body. Surface it rather than burning the retry budget.
        const body = await response.text().catch(() => "");
        throw new EmbeddingError(
          `embedding request rejected: HTTP ${response.status} ${body.slice(0, 400)}`,
        );
      }

      const payload = (await response.json()) as EmbeddingResponse;
      if (payload.error) {
        throw new EmbeddingError(`provider error: ${payload.error.message ?? "unknown"}`, payload.error);
      }

      return validate(payload, texts.length);
    }

    throw new EmbeddingError("embedding request exhausted its retries", lastError);
  }

  /**
   * Check the response is usable before anything stores it.
   *
   * Order and count are load-bearing: the caller pairs these vectors with its
   * own array by index, so a short or reordered response would attach every
   * vector to the wrong text — and nothing downstream could detect it. A
   * wrong-width vector is worse still, because Neo4j would reject the write
   * only at index time, far from the cause.
   */
  function validate(payload: EmbeddingResponse, expected: number): number[][] {
    const data = payload.data;
    if (!Array.isArray(data)) {
      throw new EmbeddingError("provider returned no data array", payload);
    }
    if (data.length !== expected) {
      throw new EmbeddingError(
        `provider returned ${data.length} vectors for ${expected} inputs — ` +
          "refusing, because the caller pairs these by index",
      );
    }

    // Sort by the provider's own index when it supplies one, rather than
    // trusting array order.
    const ordered = data.every((d) => typeof d.index === "number")
      ? [...data].sort((a, b) => (a.index as number) - (b.index as number))
      : data;

    return ordered.map((entry, i) => {
      const vector = entry.embedding;
      if (!Array.isArray(vector) || vector.some((v) => typeof v !== "number")) {
        throw new EmbeddingError(`vector ${i} is not an array of numbers`, entry);
      }
      if (vector.length !== dimensions) {
        throw new EmbeddingError(
          `vector ${i} has ${vector.length} dimensions, expected ${dimensions}. ` +
            "A dimension change means re-embedding the whole corpus, so this is " +
            "refused rather than written alongside vectors of a different width.",
        );
      }
      return vector as number[];
    });
  }

  return {
    model,
    dimensions,
    maxBatch,

    async embed(texts, options) {
      if (texts.length === 0) return [];

      // Empty strings are rejected rather than embedded. A zero-information
      // vector is still a point in the space and will match things.
      const blank = texts.findIndex((t) => t.trim().length === 0);
      if (blank >= 0) {
        throw new EmbeddingError(`text at index ${blank} is empty — nothing to embed`);
      }

      if (texts.length <= maxBatch) return request(texts, options);

      // Sequential, not parallel. The provider rate-limits, and a burst of
      // concurrent batches during a corpus-wide pass earns a 429 that costs
      // more in retries than the concurrency saved.
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += maxBatch) {
        out.push(...(await request(texts.slice(i, i + maxBatch), options)));
      }
      return out;
    },
  };
}

const backoffMs = (attempt: number) => Math.min(8_000, 500 * 2 ** attempt);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
