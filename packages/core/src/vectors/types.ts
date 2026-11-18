/**
 * Where vectors live.
 *
 * A port, for the same reason the LLM provider is one: the store is going to
 * change, and retrieval must not notice. Neo4j holds the vectors today and
 * cannot hold them for long — each is 1,024 floats, Sahih Bukhari alone is
 * ~208,000 of them, and `ilmi-neo4j` runs with a 1 GB page cache.
 *
 * ── What stays in the graph ────────────────────────────────────────────────
 * Only the vectors move. The graph keeps the narration, its grade, its tier
 * and rung, its kitab and its narrators — everything a citation is made of,
 * and everything the gate checks. A vector store answers "what is similar";
 * the graph answers "what is this, and may it be cited". Splitting those is
 * the point, not a compromise.
 *
 * So a search returns IDENTIFIERS and the matched text, never a citation. The
 * retriever then hydrates from the graph exactly as it does now.
 *
 * ── Why this seam, now ─────────────────────────────────────────────────────
 * Enrichment is the only genuinely expensive step — one model call per
 * narration. Its output is stored on the narration itself, so moving stores
 * costs a re-embed (~$0.01 per million tokens) and never a re-enrich. Putting
 * the port in before the corpus is loaded means the move stays that cheap.
 */

import type { Grade, HadithId, Language, VectorKind } from "@ilmi/contracts";

/** One stored vector, with enough provenance to detect a mixed index. */
export interface StoredVector {
  hadithId: HadithId;
  kind: VectorKind;
  /**
   * The language of `text`. Typed rather than a bare string: upstream's
   * language column is free-form and a typo there silently became Arabic
   * once already, so the boundary into the store is closed.
   */
  language: Language;
  /** The text this vector was produced from, shown to explain a match. */
  text: string;
  vector: number[];
  /** Model that produced it. A store holding two models is silently broken. */
  model: string;
  /** Enrichment version the source text came from. */
  enrichmentVersion: string;

  /**
   * A stable hash of `text`, so the store can build its identifier without
   * re-deriving one. Every store must produce the SAME key from it, which is
   * what lets a corpus move between stores without being re-derived.
   */
  textHash: string;

  /* ── The gate's fields ──────────────────────────────────────────────────
   * Carried with the vector so a candidate can be rejected BEFORE anything is
   * paid for it — a reranker call, a hydration round trip. They are a
   * snapshot taken at enrichment time, which is sound only because a change
   * to any of them upstream clears the enrichment marker and forces the
   * narration to be re-derived. If that ever stops being true, these go
   * stale silently and an ungradeable narration becomes citable. */
  grade: Grade;
  gradeAssessed: boolean;
  rung: string;
  tier: string;
}

export interface VectorWriteResult {
  written: number;
  /**
   * Units the store declined — in the Neo4j adapter, those whose narration is
   * absent. Reported rather than thrown: a partial enrichment run should
   * finish and say what it held back.
   */
  held: number;
}

/** One match. Deliberately not a citation — see the note above. */
export interface VectorMatch {
  hadithId: HadithId;
  kind: VectorKind;
  language: Language;
  /**
   * Cosine similarity in [-1,1]. Comparable within a kind, never across.
   *
   * Qdrant returns this directly and it can legitimately be negative; do not
   * assume [0,1]. Rank fusion only reads the ORDER, so the range matters only
   * where a raw score is displayed.
   */
  similarity: number;
  text: string;

  /* The gate's fields, so a match can be judged without a lookup. */
  grade: Grade;
  gradeAssessed: boolean;
  rung: string;
  tier: string;
}

export interface VectorStore {
  /** A name for logs and for refusing a mismatched configuration. */
  readonly name: string;

  write(units: readonly StoredVector[]): Promise<VectorWriteResult>;

  /**
   * Nearest neighbours of `vector` within one kind.
   *
   * Language is NOT a parameter, deliberately. One shared multilingual space
   * is the whole reason an English question can match an Arabic narration;
   * filtering by language would discard the feature.
   */
  search(kind: VectorKind, vector: number[], k: number): Promise<VectorMatch[]>;

  /** Drop every vector for a narration, before re-deriving it. */
  clear(hadithId: HadithId): Promise<number>;

  /** How many vectors are stored, for capacity reporting. */
  count(): Promise<number>;
}
