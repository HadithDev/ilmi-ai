/**
 * What reranking must never do.
 *
 * Reordering evidence is the one step here that sits between retrieval and an
 * answer about religion, so its failure modes matter more than its wins. Each
 * of these is a way it could quietly remove evidence rather than reorder it.
 */

import { describe, expect, it } from "bun:test";
import { createNullReranker } from "./provider.ts";
import type { RerankCandidate, Reranker } from "./types.ts";

const candidates: RerankCandidate[] = [
  { id: "a", text: "fasting while travelling" },
  { id: "b", text: "the merit of Ramadan" },
  { id: "c", text: "breaking the fast at sunset" },
];

describe("the null reranker", () => {
  it("keeps every candidate in the given order", async () => {
    const out = await createNullReranker().rerank("anything", candidates);
    expect(out.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("reports zero relevance rather than inventing a score", async () => {
    // A fabricated 0.5 would flow into any abstention threshold and silently
    // decide what counts as sufficient evidence.
    const out = await createNullReranker().rerank("anything", candidates);
    expect(out.every((r) => r.relevance === 0)).toBe(true);
  });

  it("honours topN", async () => {
    const out = await createNullReranker().rerank("anything", candidates, { topN: 2 });
    expect(out.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("returns nothing for nothing", async () => {
    expect(await createNullReranker().rerank("q", [])).toEqual([]);
  });
});

/* The ordering contract the retriever depends on, exercised through a fake so
 * it is testable without a network. Mirrors `rerankCitable` in retriever.ts. */

function orderBy(scores: Record<string, number>): Reranker {
  return {
    name: "fake",
    async rerank(_q, cands) {
      return cands
        .filter((c) => c.id in scores)
        .map((c) => ({ id: c.id, relevance: scores[c.id]! }))
        .sort((a, b) => b.relevance - a.relevance);
    },
  };
}

async function order(reranker: Reranker, items: RerankCandidate[]): Promise<string[]> {
  let scores: Map<string, number>;
  try {
    const results = await reranker.rerank("q", items);
    scores = new Map(results.map((r) => [r.id, r.relevance]));
  } catch {
    return items.map((i) => i.id);
  }
  return [...items]
    .sort((a, b) => {
      const sa = scores.get(a.id);
      const sb = scores.get(b.id);
      if (sa === undefined && sb === undefined) return 0;
      if (sa === undefined) return 1;
      if (sb === undefined) return -1;
      return sb - sa;
    })
    .map((i) => i.id);
}

describe("reranked ordering", () => {
  it("promotes the candidate that actually answers the question", async () => {
    // The case the whole feature exists for: the right narration arrives third
    // with a similarity indistinguishable from two that merely share its
    // vocabulary.
    const ranked = await order(orderBy({ a: 0.94, b: 0.22, c: 0.41 }), candidates);
    expect(ranked).toEqual(["a", "c", "b"]);
  });

  it("keeps candidates the reranker did not score, behind those it did", async () => {
    // A reranker that omits a candidate must not delete the evidence. Dropping
    // is the caller's decision, never the transport's.
    const ranked = await order(orderBy({ a: 0.9 }), candidates);
    expect(ranked).toEqual(["a", "b", "c"]);
    expect(ranked).toHaveLength(3);
  });

  it("falls back to the fused order when reranking fails", async () => {
    // A failed reorder is not a failed answer. Losing the response because an
    // optional ordering step was unavailable is the worse outcome.
    const broken: Reranker = {
      name: "broken",
      async rerank() {
        throw new Error("502 from the provider");
      },
    };
    expect(await order(broken, candidates)).toEqual(["a", "b", "c"]);
  });
});
