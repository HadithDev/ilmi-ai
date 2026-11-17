/**
 * Whether anything reranks.
 *
 * Off is a real option, not a degraded one: reranking costs a network call on
 * the critical path, and an answer built from fused vector search alone is the
 * behaviour everything measured so far was measured against.
 */

import { createOpenRouterReranker } from "./openrouter.ts";
import type { RerankCandidate, RerankResult, Reranker } from "./types.ts";

export type RerankProvider = "none" | "openrouter";

export interface RerankConfig {
  provider?: RerankProvider;
  apiKey?: string | undefined;
  model?: string | undefined;
  appUrl?: string | undefined;
  appName?: string | undefined;
}

/**
 * A reranker that does nothing, honestly.
 *
 * It returns every candidate in the order given with a relevance of 0 — NOT a
 * fabricated score. A made-up 0.5 would flow into a threshold and silently
 * decide what counts as sufficient evidence.
 */
export function createNullReranker(): Reranker {
  return {
    name: "none",
    async rerank(
      _question: string,
      candidates: readonly RerankCandidate[],
      options?: { topN?: number },
    ): Promise<RerankResult[]> {
      const kept = options?.topN ? candidates.slice(0, options.topN) : candidates;
      return kept.map((c) => ({ id: c.id, relevance: 0 }));
    },
  };
}

export function createReranker(config: RerankConfig): Reranker {
  const provider = config.provider ?? "none";
  if (provider === "none") return createNullReranker();

  if (!config.apiKey) {
    // At wiring time, not at the first question. A reranker that constructs
    // and throws on someone's first search is far harder to diagnose than a
    // deployment that refuses to start.
    throw new Error("RERANK_PROVIDER=openrouter requires OPENROUTER_API_KEY");
  }

  return createOpenRouterReranker({
    apiKey: config.apiKey,
    ...(config.model ? { model: config.model } : {}),
    ...(config.appUrl ? { appUrl: config.appUrl } : {}),
    ...(config.appName ? { appName: config.appName } : {}),
  });
}
