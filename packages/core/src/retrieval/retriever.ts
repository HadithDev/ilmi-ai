/**
 * Retrieval — finding the evidence an answer is built from.
 *
 * This determines answer quality. Generation cannot recover from evidence that
 * was never retrieved, which is why the eval harness measures THIS interface
 * directly rather than going through HTTP.
 *
 * The shape: embed the question once, search each vector kind separately, fuse
 * by rank, then gate. Traversal from the search entry point is deliberately
 * not here yet — see "What this does not do" at the foot of the file.
 */

import {
  isCitableRung,
  pathTier,
  type Grade,
  type Language,
  type VectorKind,
} from "@ilmi/contracts";
import { IlmiError } from "../errors.ts";
import type { GraphClient } from "../graph/driver.ts";
import { VECTOR_INDEX_NAMES } from "../graph/schema.ts";
import { fuse, type FusedHit, type KindHit } from "./fuse.ts";
import {
  RETRIEVAL_GRADE_FILTER,
  type RetrievalQuery,
  type RetrievalResult,
  type RetrievedHadith,
  type Retriever,
} from "./types.ts";

export interface RetrieverDeps {
  graph: GraphClient;
  /**
   * Turns query text into a vector.
   *
   * Supplied rather than constructed so the eval harness can inject a stub and
   * so a self-hosted model is a wiring change. It must be the SAME model that
   * produced the stored vectors — a different one shares no space with them and
   * cosine distance between the two is meaningless, with nothing failing.
   */
  embed: (text: string, role: "query" | "document") => Promise<number[]>;
}

export class RetrievalError extends IlmiError {
  readonly code = "retrieval_failed";
}

/**
 * Candidates pulled from each index before fusion.
 *
 * Deliberately wider than the number returned. Fusion needs room to reward a
 * narration that several kinds agree on at middling rank over one that a
 * single kind puts first — with a tight per-index k, the agreement signal
 * never appears because the lists barely overlap.
 */
const CANDIDATES_PER_KIND = 20;

const ALL_KINDS: VectorKind[] = ["question", "scenario", "matn", "summary"];

export function createRetriever(deps: RetrieverDeps): Retriever {
  return {
    async retrieve(query: RetrievalQuery): Promise<RetrievalResult> {
      const text = query.question.trim();
      if (!text) throw new RetrievalError("empty question");

      // Embedded once and reused across all four indexes. Embedding per index
      // would quadruple the cost and latency for an identical vector.
      const vector = await deps.embed(text, "query");

      // Searched in parallel: four independent index reads with no ordering
      // between them, and the slowest determines latency either way.
      const lists = Object.fromEntries(
        await Promise.all(
          ALL_KINDS.map(async (kind) => [kind, await searchKind(deps.graph, kind, vector)] as const),
        ),
      ) as Partial<Record<VectorKind, KindHit[]>>;

      const fused = fuse(lists);
      if (fused.length === 0) return { hadiths: [], steps: [] };

      // Hydrated in one query rather than per hit. At 20 candidates per kind
      // the fused list can hold 80 narrations, and 80 round trips to render a
      // page of evidence is the kind of thing that only shows up under load.
      const hydrated = await hydrate(
        deps.graph,
        fused.slice(0, query.limit * 3).map((f) => f.hadithId),
      );

      const results: RetrievedHadith[] = [];
      for (const hit of fused) {
        if (results.length >= query.limit) break;
        const node = hydrated.get(hit.hadithId);
        if (!node) continue;

        const verdict = gate(node);
        if (!verdict.ok) continue;

        results.push(toRetrieved(hit, node));
      }

      return { hadiths: results, steps: [] };
    },
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * The gate
 * ────────────────────────────────────────────────────────────────────────── */

interface HadithNode {
  hadithId: string;
  reference: string;
  collection: string;
  chapterName: string | null;
  grade: string;
  gradeAssessed: boolean | null;
  rung: string | null;
  tier: string | null;
  matnAr: string | null;
  matnEn: string | null;
  matnUr: string | null;
  isnadText: string | null;
  verification: string | null;
}

/**
 * May this narration reach an answer?
 *
 * Three independent checks, and the duplication with ingestion is deliberate:
 * the cost of a weak or uncitable narration reaching someone asking a
 * religious question is high enough to justify gates that can fail separately.
 *
 * Note what is NOT checked: `gradeAssessed`. An unassessed grade does not
 * disqualify a narration — almost the whole corpus would vanish. It travels
 * with the citation instead, so the reader is told rather than the evidence
 * being hidden. See adr-007.
 */
function gate(node: HadithNode): { ok: true } | { ok: false; why: string } {
  if (!RETRIEVAL_GRADE_FILTER.includes(node.grade as Grade)) {
    return { ok: false, why: `grade ${node.grade}` };
  }

  // Path tier over a pure vector hit is just the node's own tier — there is no
  // traversal yet. Computed through `pathTier` regardless, so adding traversal
  // later extends the array rather than introducing the concept.
  if (pathTier([(node.tier ?? "fed") as "sovereign" | "fed"]) !== "sovereign") {
    return { ok: false, why: "fed tier" };
  }

  if (!isCitableRung((node.rung ?? "derived") as never)) {
    return { ok: false, why: `rung ${node.rung}` };
  }

  // Something readable must exist, or the citation cannot be shown.
  if (!node.matnAr && !node.matnEn && !node.matnUr) {
    return { ok: false, why: "no text in any language" };
  }

  return { ok: true };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Graph access
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Search one vector index.
 *
 * Language is deliberately NOT filtered. Cross-lingual matching is the whole
 * reason for one shared embedding space — an English question matching an
 * Urdu generated question is the feature, not a leak. Measured: the English of
 * a narration against its own Arabic scores 0.829.
 */
async function searchKind(
  graph: GraphClient,
  kind: VectorKind,
  vector: number[],
): Promise<KindHit[]> {
  const rows = await graph.read<{
    hadithId: string;
    language: string;
    similarity: number;
    text: string;
  }>(
    `
    CALL db.index.vector.queryNodes($index, toInteger($k), $vector)
      YIELD node, score
    MATCH (h:Hadith)-[:HAS_EMBEDDING]->(node)
    RETURN h.hadithId   AS hadithId,
           node.language AS language,
           score         AS similarity,
           node.text     AS text
    ORDER BY score DESC
    `,
    { index: VECTOR_INDEX_NAMES[kind], k: CANDIDATES_PER_KIND, vector },
  );

  return rows.map((r) => ({ ...r, kind }));
}

/** Load the narrations behind a set of ids, in one query. */
async function hydrate(
  graph: GraphClient,
  hadithIds: readonly string[],
): Promise<Map<string, HadithNode>> {
  if (hadithIds.length === 0) return new Map();

  const rows = await graph.read<HadithNode>(
    `
    MATCH (h:Hadith) WHERE h.hadithId IN $ids
    RETURN h.hadithId      AS hadithId,
           h.reference     AS reference,
           h.collection    AS collection,
           h.chapterName   AS chapterName,
           h.grade         AS grade,
           h.gradeAssessed AS gradeAssessed,
           h.rung          AS rung,
           h.tier          AS tier,
           h.matn_ar       AS matnAr,
           h.matn_en       AS matnEn,
           h.matn_ur       AS matnUr,
           h.isnad_en      AS isnadText,
           // Per language upstream; the English one is reported because it is
           // the language almost every row has. A citation carries the level
           // for the language it actually quotes.
           h.verification_matn_en AS verification
    `,
    { ids: [...hadithIds] },
  );

  return new Map(rows.map((r) => [r.hadithId, r]));
}

function toRetrieved(hit: FusedHit, node: HadithNode): RetrievedHadith {
  const text: Partial<Record<Language, string>> = {};
  if (node.matnAr) text.ar = node.matnAr;
  if (node.matnEn) text.en = node.matnEn;
  if (node.matnUr) text.ur = node.matnUr;

  return {
    hadithId: node.hadithId as RetrievedHadith["hadithId"],
    reference: node.reference,
    collection: node.collection,
    grade: node.grade as Grade,
    text,
    ...(node.isnadText ? { isnadText: node.isnadText } : {}),
    score: hit.score,
    via: { kind: "search", matched: hit.bestKind },
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * What this does not do
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Deliberately absent, and worth stating so nobody assumes otherwise:
 *
 * - **No traversal.** `steps` is always empty. Kitab siblings, verse
 *   references and scholar-signed juristic edges are not followed, so a
 *   narration reachable only by an edge is missed. The tier arithmetic is
 *   already written for it.
 * - **No reranker.** Fusion is the whole ranking. A cross-encoder over the top
 *   20 would likely be the single biggest precision win available.
 * - **No verse or tafsir retrieval.** The citation contract carries them and
 *   this searches only `:Hadith` vectors, so a question whose answer is a
 *   verse finds nothing.
 * - **No tuned weights.** `KIND_WEIGHTS` is an informed guess. It is the first
 *   thing the gold set should settle.
 *
 * Each is a real gap rather than a simplification, and none of them is hidden
 * behind a plausible-looking partial result.
 */
export { CANDIDATES_PER_KIND };
