/**
 * Reranking through OpenRouter.
 *
 * OpenRouter added a first-class `/api/v1/rerank` endpoint, which is why this
 * costs no new vendor, no new credential and no new failure mode: the same key
 * that serves chat and embeddings serves this.
 *
 * Default model is `qwen/qwen3-reranker-8b`, open-weight (adr-027):
 *   - The owner asked on 2026-12-26 for open models everywhere in Ilmi. The
 *     previous default, `cohere/rerank-5-fast`, is closed. Set `RERANK_MODEL`
 *     to go back to it.
 *   - ~$0.20 per million tokens, about $0.0016 a query at twenty candidates:
 *     ten times Cohere's price and still a rounding error beside one answer.
 *   - Qwen3 models are trained on 100+ languages including Arabic and Urdu.
 *     Urdu is absent from every published reranking benchmark found, so treat
 *     Urdu reranking as unvalidated, as it was with Cohere.
 *   - Scores are the model's probability that a passage answers the query, in
 *     [0,1]. Nothing thresholds on them today (ordering only); anything that
 *     starts to must be calibrated against this model, not Cohere's numbers.
 *     See the note in types.ts.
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

export const DEFAULT_RERANK_MODEL = "qwen/qwen3-reranker-8b";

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
