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
import type { VectorStore } from "../vectors/types.ts";
import type { Reranker } from "../rerank/types.ts";
import { fuse, type FusedHit, type KindHit } from "./fuse.ts";
import {
  RETRIEVAL_GRADE_FILTER,
  type RetrievalQuery,
  type RetrievalResult,
  type RetrievedHadith,
  type Retriever,
} from "./types.ts";

export interface RetrieverDeps {
  /**
   * The graph, for hydration and the gate.
   *
   * Still required after vectors moved out: a match is an identifier, and
   * everything that makes it citable — grade, tier, rung, kitab, narrators —
   * lives here. A vector store answers "what is similar"; this answers "what
   * is this, and may it be cited".
   */
  graph: GraphClient;
  /**
   * Where the vectors are.
   *
   * A port, because the answer changes: Neo4j today, Postgres next, something
   * built for the job when books arrive. Retrieval never learns which.
   */
  vectors: VectorStore;
  /**
   * Turns query text into a vector.
   *
   * Supplied rather than constructed so the eval harness can inject a stub and
   * so a self-hosted model is a wiring change. It must be the SAME model that
   * produced the stored vectors — a different one shares no space with them and
   * cosine distance between the two is meaningless, with nothing failing.
   */
  embed: (text: string, role: "query" | "document") => Promise<number[]>;
  /**
   * Reorders the surviving candidates by reading them against the question.
   *
   * Optional, and absent means the fused order stands — which is what every
   * similarity figure recorded so far was measured against. See core/rerank.
   */
  rerank?: Reranker;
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

/**
 * How many citable candidates the reranker is given.
 *
 * Wider than the number returned, or reranking has nothing to reorder; narrow
 * enough that one request stays inside the model's window and inside a
 * latency anyone would accept. Twenty is where the published gains were
 * measured and where the cost is still a fraction of a cent.
 */
const RERANK_CANDIDATES = 20;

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
          ALL_KINDS.map(
            async (kind) =>
              [kind, await deps.vectors.search(kind, vector, CANDIDATES_PER_KIND)] as const,
          ),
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

      // Gated BEFORE reranking, deliberately. Reranking is a paid network call
      // and a narration that cannot be cited must not be in the answer at any
      // rank — so there is no reason to pay to order it, and every reason not
      // to let it occupy one of the slots the reranker is choosing between.
      const citable: { hit: FusedHit; node: HadithNode }[] = [];
      for (const hit of fused) {
        const node = hydrated.get(hit.hadithId);
        if (!node) continue;
        if (!gate(node).ok) continue;
        citable.push({ hit, node });
        if (citable.length >= RERANK_CANDIDATES) break;
      }

      const ordered = deps.rerank ? await rerankCitable(deps.rerank, text, citable) : citable;

      return {
        hadiths: ordered.slice(0, query.limit).map(({ hit, node }) => toRetrieved(hit, node)),
        steps: [],
      };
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
 * Reorder by relevance, keeping anything the reranker did not mention.
 *
 * A reranker that silently drops candidates would turn a transport hiccup into
 * missing evidence, so unscored candidates are kept in their fused order
 * BEHIND the scored ones. And a failed rerank is not a failed answer: the
 * fused order is a perfectly serviceable fallback, and losing the whole
 * response because the reordering step was unavailable would be a worse
 * outcome than an answer ordered slightly less well.
 */
async function rerankCitable(
  reranker: Reranker,
  question: string,
  citable: readonly { hit: FusedHit; node: HadithNode }[],
): Promise<{ hit: FusedHit; node: HadithNode }[]> {
  if (citable.length <= 1) return [...citable];

  let scores: Map<string, number>;
  try {
    const results = await reranker.rerank(
      question,
      // The matched text, not the narration. The reranker should judge what
      // actually caused the hit — a generated question, a scenario — because
      // that is the thing claiming to answer the question.
      citable.map(({ hit }) => ({ id: hit.hadithId, text: hit.bestText })),
    );
    scores = new Map(results.map((r) => [r.id, r.relevance]));
  } catch {
    return [...citable];
  }

  return [...citable].sort((a, b) => {
    const sa = scores.get(a.hit.hadithId);
    const sb = scores.get(b.hit.hadithId);
    if (sa === undefined && sb === undefined) return 0;
    if (sa === undefined) return 1;
    if (sb === undefined) return -1;
    return sb - sa;
  });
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
