/**
 * Reranking — reading the question and a candidate together.
 *
 * Vector search is fast because every passage was embedded long before anyone
 * asked anything: the text never saw the question. That is what makes it work
 * over millions of passages, and why it is only roughly right. A reranker is a
 * cross-encoder — one model pass over the PAIR — which is far more accurate
 * and far too slow to run over a corpus. So it runs over the top twenty.
 *
 * ── Why the score matters as much as the order ─────────────────────────────
 * Rule 2 says "I don't have verified evidence for this" is a correct answer.
 * That needs a THRESHOLD, and a threshold needs a calibrated score — one that
 * means "probability this document is useful" rather than "this one beat that
 * one". Published work on Arabic reranking (GATE, OSACT7 2026) found models
 * posting excellent nDCG while their positive and negative score
 * distributions overlapped almost completely: one had a margin of 0.0002 and
 * a false-positive rate at 95% recall of 0.645. Such a model ranks beautifully
 * and cannot be thresholded at all.
 *
 * So `relevance` is documented as calibrated, and any adapter whose model does
 * not provide that must say so rather than normalising something else into the
 * same field.
 */

export interface RerankCandidate {
  /** Opaque to the reranker; returned so the caller can rejoin its own data. */
  id: string;
  /** What the model reads: the narration itself, never text we generated. */
  text: string;
}

export interface RerankResult {
  id: string;
  /** Calibrated in [0,1]: roughly, the probability this answers the question. */
  relevance: number;
}

export interface Reranker {
  /** For logs, and for refusing a configuration that silently did nothing. */
  readonly name: string;

  /**
   * Score candidates against the question, best first.
   *
   * Implementations must preserve every candidate unless `topN` is given —
   * dropping is the caller's decision, because the caller is the one that
   * knows whether an empty result should become an abstention.
   */
  rerank(
    question: string,
    candidates: readonly RerankCandidate[],
    options?: { topN?: number },
  ): Promise<RerankResult[]>;
}
