/**
 * Retrieval metrics.
 *
 * Pure functions over ids — no graph, no models, no network. That makes them
 * unit-testable, which matters because a scoring bug is the worst kind: it
 * does not crash, it just reports the wrong number and everyone believes it.
 */

export interface ScoredQuery {
  id: string;
  language: string;
  /** Ids returned by retrieval, best first. */
  retrieved: string[];
  /** Ids that had to appear. */
  must: string[];
  /** Ids that were nice to have. */
  should: string[];
}

/** Fraction of required ahadith that appeared in the top k. */
export function recallAtK(query: ScoredQuery, k: number): number {
  if (query.must.length === 0) return 1;
  const topK = new Set(query.retrieved.slice(0, k));
  const found = query.must.filter((id) => topK.has(id)).length;
  return found / query.must.length;
}

/** Fraction of the top k that were wanted at all (must or should). */
export function precisionAtK(query: ScoredQuery, k: number): number {
  const topK = query.retrieved.slice(0, k);
  if (topK.length === 0) return 0;
  const wanted = new Set([...query.must, ...query.should]);
  return topK.filter((id) => wanted.has(id)).length / topK.length;
}

/**
 * Reciprocal rank of the first required hadith.
 *
 * Distinguishes "found it at position 1" from "found it at position 9" —
 * both score identically on recall, but only one survives a reranker's cut or
 * a reader's attention.
 */
export function reciprocalRank(query: ScoredQuery): number {
  const must = new Set(query.must);
  const index = query.retrieved.findIndex((id) => must.has(id));
  return index === -1 ? 0 : 1 / (index + 1);
}

export interface LanguageReport {
  language: string;
  queries: number;
  recallAt5: number;
  recallAt10: number;
  precisionAt5: number;
  mrr: number;
}

const mean = (values: number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Aggregate per language — never across languages.
 *
 * A system with strong English recall and weak Urdu recall averages to
 * "acceptable" and hides the failure from exactly the users least likely to be
 * able to report it. Splitting the report is the only way that stays visible.
 */
export function report(queries: ScoredQuery[]): LanguageReport[] {
  const byLanguage = new Map<string, ScoredQuery[]>();
  for (const query of queries) {
    const bucket = byLanguage.get(query.language) ?? [];
    bucket.push(query);
    byLanguage.set(query.language, bucket);
  }

  return [...byLanguage.entries()]
    .map(([language, group]) => ({
      language,
      queries: group.length,
      recallAt5: mean(group.map((q) => recallAtK(q, 5))),
      recallAt10: mean(group.map((q) => recallAtK(q, 10))),
      precisionAt5: mean(group.map((q) => precisionAtK(q, 5))),
      mrr: mean(group.map(reciprocalRank)),
    }))
    .sort((a, b) => a.language.localeCompare(b.language));
}
