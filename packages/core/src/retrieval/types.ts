/**
 * Retrieval — finding the evidence an answer is built from.
 *
 * This is the part of the system that determines answer quality. Generation
 * cannot recover from evidence that was never retrieved, which is why the eval
 * harness measures *this* interface directly rather than going through the
 * HTTP layer.
 *
 * The shape is: search finds an entry point into the graph, then traversal
 * gathers everything connected that bears on the question. Neither alone is
 * enough — a user's phrasing often shares no vocabulary with the hadith that
 * resolves their question, so similarity ranks it low and only an edge reaches
 * it.
 */

import type { Grade, HadithId, Language } from "@ilmi/contracts";

/** A hadith as retrieval sees it, before it becomes a citation. */
export interface RetrievedHadith {
  hadithId: HadithId;
  reference: string;
  collection: string;
  grade: Grade;
  /**
   * Whether that grade is a judgement or an unset default.
   *
   * REQUIRED, and carried all the way to the citation. Upstream's column
   * defaults to `sahih` and nothing writes it, so a citation that showed the
   * grade without this would assert an authenticity nobody ever assessed.
   * The agent hardcoded `false` here before this field existed, which was
   * accidentally honest and would have stopped being so.
   */
  gradeAssessed: boolean;
  /**
   * `ai_checked` or `human_verified`, for the language that MATCHED — not
   * whichever language happens to be present. Each is reviewed independently
   * upstream, so an answer quoting the Urdu must not inherit the English's
   * assurance.
   */
  verification?: string;
  /** The kitab this sits in, where upstream had one. */
  chapterName?: string;
  text: Partial<Record<Language, string>>;
  isnadText?: string;
  /** Combined relevance, after reranking. Not comparable across queries. */
  score: number;
  /** Why this hadith is in the set — direct search hit, or reached by an edge. */
  via: RetrievalPath;
}

export type RetrievalPath =
  | { kind: "search"; matched: "matn" | "question" | "scenario" | "summary" | "words" | "reference" }
  | { kind: "traversal"; from: HadithId; edge: string; status: "verified" | "derived" };

export interface RetrievalQuery {
  question: string;
  language: Language;
  /** Higher for `context` mode, which needs the surrounding evidence, not
   *  just the single most on-point narration. */
  limit: number;
}

export interface RetrievalResult {
  hadiths: RetrievedHadith[];
  /** Every hop taken, for the traversal view and for debugging a bad answer. */
  steps: Array<{ from: string; edge: string; to: string; status: "verified" | "derived" }>;
}

export interface Retriever {
  retrieve(query: RetrievalQuery): Promise<RetrievalResult>;
}

/**
 * Grades permitted to reach an answer.
 *
 * Applied at query time even though ingestion already filtered. The
 * duplication is deliberate: the cost of a weak narration reaching a person
 * asking a religious question is high enough to justify two independent gates.
 */
export const RETRIEVAL_GRADE_FILTER: readonly Grade[] = ["sahih"];

/**
 * Juristic edge statuses the agent may traverse.
 *
 * Only `verified`. Abrogation and qualification are decided by scholars in the
 * upstream system and arrive already signed off — so in practice this filter
 * has nothing to exclude, and exists so that stays true if that ever changes.
 */
export const TRAVERSABLE_EDGE_STATUSES: readonly string[] = ["verified"];
