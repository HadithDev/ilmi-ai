/**
 * Reranking through OpenRouter.
 *
 * OpenRouter added a first-class `/api/v1/rerank` endpoint, which is why this
 * costs no new vendor, no new credential and no new failure mode: the same key
 * that serves chat and embeddings serves this.
 *
 * Default model is `cohere/rerank-5-fast`:
 *   - ~$0.02 per million tokens, about $0.00016 a query at twenty candidates.
 *     Roughly sixty times cheaper than asking a small chat model to score the
 *     same twenty, and an order of magnitude faster.
 *   - Explicitly lists **Arabic and Urdu** among supported languages, which
 *     most rerankers do not. Urdu in particular is absent from every published
 *     reranking benchmark found, so vendor support is the only evidence there
 *     is — treat Urdu reranking as unvalidated rather than proven.
 *   - Returns calibrated relevance, which is what makes abstention possible.
 *     See the note in types.ts about why that is not a detail.
 *
 * `baai/bge-reranker-v2-m3` would pair symmetrically with our `baai/bge-m3`
 * embeddings and posts the best published Arabic reranking numbers, but is not
 * served by OpenRouter. It is the self-hosted upgrade path, not today's choice.
 */

import { IlmiError } from "../errors.ts";
import type { RerankCandidate, RerankResult, Reranker } from "./types.ts";

export class RerankError extends IlmiError {
  readonly code = "rerank_failed";
}

export interface OpenRouterRerankConfig {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  appUrl?: string | undefined;
  appName?: string | undefined;
}

export const DEFAULT_RERANK_MODEL = "cohere/rerank-5-fast";

/**
 * Candidate text sent to the reranker, capped.
 *
 * The model's window is far larger, but a `matn` can be a long narration with
 * a full isnad and twenty of them is most of a request. The cap is generous
 * enough that truncation is rare and bounded enough that one unusual narration
 * cannot make a request fail.
 */
const MAX_CHARS = 4_000;

export function createOpenRouterReranker(config: OpenRouterRerankConfig): Reranker {
  const model = config.model ?? DEFAULT_RERANK_MODEL;
  const baseUrl = config.baseUrl ?? "https://openrouter.ai/api/v1";

  return {
    name: `openrouter:${model}`,

    async rerank(
      question: string,
      candidates: readonly RerankCandidate[],
      options?: { topN?: number },
    ): Promise<RerankResult[]> {
      if (candidates.length === 0) return [];

      const documents = candidates.map((c) => c.text.slice(0, MAX_CHARS));

      const response = await fetch(`${baseUrl}/rerank`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          "content-type": "application/json",
          ...(config.appUrl ? { "http-referer": config.appUrl } : {}),
          ...(config.appName ? { "x-title": config.appName } : {}),
        },
        body: JSON.stringify({
          model,
          query: question,
          documents,
          ...(options?.topN ? { top_n: options.topN } : {}),
        }),
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new RerankError(
          `rerank failed: ${response.status} ${response.statusText}${detail ? ` — ${detail.slice(0, 300)}` : ""}`,
        );
      }

      const body = (await response.json()) as {
        results?: { index: number; relevance_score: number }[];
      };

      if (!Array.isArray(body.results)) {
        throw new RerankError("rerank response had no results array");
      }

      const out: RerankResult[] = [];
      for (const r of body.results) {
        const candidate = candidates[r.index];
        // An index outside the array means the response does not describe the
        // request we sent. Dropping it is safer than guessing which candidate
        // was meant — a misaligned score would reorder evidence silently.
        if (!candidate) continue;
        out.push({ id: candidate.id, relevance: r.relevance_score });
      }

      // The endpoint returns best-first, but the contract says so and a sort
      // costs nothing at twenty items.
      return out.sort((a, b) => b.relevance - a.relevance);
    },
  };
}
