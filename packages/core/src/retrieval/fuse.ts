/**
 * Fusing results from several vector indexes into one ranking.
 *
 * Each kind is searched separately — see `knowledge-graph.md` for why they
 * cannot share an index — so something has to combine four ranked lists into
 * one. Reciprocal rank fusion does it without needing the scores to be
 * comparable across indexes, which they are not: a cosine of 0.88 against a
 * generated question and 0.88 against a matn do not mean the same thing.
 *
 * RRF scores by POSITION rather than by similarity:
 *
 *     score(doc) = Σ  weight(kind) / (K + rank_in_that_kind)
 *
 * which is why it is the right tool here. It is robust to one index returning
 * systematically higher numbers than another, and it rewards a narration that
 * several kinds agree on over one that a single kind loves.
 */

import type { VectorKind } from "@ilmi/contracts";

/**
 * The rank-smoothing constant.
 *
 * 60 is the value from the original RRF paper and is deliberately large
 * relative to the top-k we request: it flattens the difference between rank 1
 * and rank 2 so that agreement across kinds matters more than winning any
 * single index. Lowering it would make the system trust whichever index
 * happened to rank something first.
 */
const K = 60;

/**
 * How much each kind's opinion counts.
 *
 * Ordered by how strongly a hit indicates the user's actual intent:
 *
 *  - `question` — the narration was tagged as answering roughly this. The
 *    strongest signal there is, and the one that exists to close the
 *    vocabulary gap. Measured: 0.887 on a real question against 0.762 for the
 *    matn of the same narration.
 *  - `scenario` — the user described a situation rather than asking. Nearly as
 *    strong, and it is how most people with a real problem write.
 *  - `matn` — the actual wording. Weaker for a situational question and
 *    STRONGEST for someone quoting a half-remembered phrase, which is why it
 *    is weighted rather than dropped.
 *  - `summary` — broad topical overlap. Useful for recall, poor for precision.
 *
 * These are a starting point, not a measurement. They are the first thing the
 * gold set should be used to tune, and until then they are an informed guess
 * that should be described as one.
 */
export const KIND_WEIGHTS: Record<VectorKind, number> = {
  question: 1.0,
  scenario: 0.9,
  matn: 0.7,
  summary: 0.5,
};

export interface KindHit {
  hadithId: string;
  kind: VectorKind;
  language: string;
  /** Raw cosine, kept for display and debugging — never for cross-kind maths. */
  similarity: number;
  /** The text that matched, so an answer can show WHY this was retrieved. */
  text: string;

  /* The gate's fields, carried from the vector payload so a candidate can be
   * rejected before anything is spent on it. They must survive fusion: a
   * narration surfaced by four kinds is one candidate, and dropping them here
   * would mean gating after hydration, which is the expensive order. */
  grade: string;
  gradeAssessed: boolean;
  rung: string;
  tier: string;
}

export interface FusedHit {
  hadithId: string;
  /** Fused rank score. Comparable within one query, meaningless across queries. */
  score: number;
  /** Which kind contributed most. Drives the `via` on the result. */
  bestKind: VectorKind;
  bestSimilarity: number;
  bestText: string;
  bestLanguage: string;
  /** Every kind that surfaced this narration. More kinds = stronger agreement. */
  kinds: VectorKind[];

  /* Carried through from whichever hit was strongest. Identical across a
   * narration's hits by construction — they are properties of the narration,
   * not of the vector — so taking them from the best hit is not a choice
   * between conflicting values. */
  grade: string;
  gradeAssessed: boolean;
  rung: string;
  tier: string;
}

/**
 * Fuse per-kind result lists into one ranking.
 *
 * `lists` is keyed by kind and each list must already be in descending
 * similarity order — the rank is taken from the array position, so an
 * unsorted list would be scored as though it were sorted.
 */
export function fuse(lists: Partial<Record<VectorKind, KindHit[]>>): FusedHit[] {
  const accumulated = new Map<string, FusedHit>();

  for (const [kind, hits] of Object.entries(lists) as [VectorKind, KindHit[]][]) {
    const weight = KIND_WEIGHTS[kind] ?? 0.5;

    hits.forEach((hit, index) => {
      const contribution = weight / (K + index + 1);
      const existing = accumulated.get(hit.hadithId);

      if (!existing) {
        accumulated.set(hit.hadithId, {
          hadithId: hit.hadithId,
          score: contribution,
          bestKind: kind,
          bestSimilarity: hit.similarity,
          bestText: hit.text,
          bestLanguage: hit.language,
          kinds: [kind],
          grade: hit.grade,
          gradeAssessed: hit.gradeAssessed,
          rung: hit.rung,
          tier: hit.tier,
        });
        return;
      }

      existing.score += contribution;
      existing.kinds.push(kind);

      // "Best" is the highest-weighted kind that matched, not the highest
      // cosine — the point is to tell a reader which kind of match this was,
      // and a weak question hit is more informative than a strong summary one.
      if (weight > (KIND_WEIGHTS[existing.bestKind] ?? 0)) {
        existing.bestKind = kind;
        existing.bestSimilarity = hit.similarity;
        existing.bestText = hit.text;
        existing.bestLanguage = hit.language;
      }
    });
  }

  return [...accumulated.values()].sort((a, b) => b.score - a.score);
}
