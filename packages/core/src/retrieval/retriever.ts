/**
 * Retrieval — finding the evidence an answer is built from.
 *
 * This determines answer quality. Generation cannot recover from evidence that
 * was never retrieved, which is why the eval harness measures THIS interface
 * directly rather than going through HTTP.
 *
 * One search for one text: embed it, search each vector kind separately, fuse
 * by rank, then gate. Answers no longer come from this. They use `library.ts`,
 * which searches many ways and ranks once; this stays as the baseline that
 * `ops/search-eval.ts` measures it against, and the eval harness's port.
 */

import {
  isCitableRung,
  pathTier,
  type Grade,
  type Language,
  type VectorKind,
} from "@ilmi/contracts";
import { IlmiError } from "../errors.ts";
import type { Database } from "../db/client.ts";
import { hydrate, type HydratedHadith } from "../corpus/queries.ts";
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
   * The corpus, for hydration.
   *
   * A match is an identifier and a snippet. Everything a citation is made of
   * — the narration in each language, its reference, its kitab — lives here.
   * The vector store answers "what is similar"; this answers "what is this".
   */
  db: Database;
  /**
   * Where the vectors are.
   *
   * A port, because the answer has changed before (Neo4j, then Qdrant) and will
   * again when books arrive. Retrieval never learns which.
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

      // Gate FIRST, on the fields the match already carries, then hydrate
      // only the survivors. The order matters twice over: a narration that
      // cannot be cited must not occupy a reranker slot, and fetching the
      // text of eighty candidates to discard sixty of them is most of the
      // bytes in a query.
      const passed = fused.filter((hit) => gateMatch(hit).ok).slice(0, RERANK_CANDIDATES);

      // One query, not one per hit. The fused list can hold eighty
      // narrations, and eighty round trips to render a page of evidence is
      // the kind of thing that only shows up under load.
      const hydrated = await hydrate(deps.db, passed.map((f) => f.hadithId));

      // Gated BEFORE reranking, deliberately. Reranking is a paid network call
      // and a narration that cannot be cited must not be in the answer at any
      // rank — so there is no reason to pay to order it, and every reason not
      // to let it occupy one of the slots the reranker is choosing between.
      const citable: { hit: FusedHit; node: HydratedHadith }[] = [];
      for (const hit of passed) {
        const node = hydrated.get(hit.hadithId);
        // A vector whose narration is absent. Harmless and expected during a
        // rebuild — the stores are separate and the corpus is the one that
        // leads. Dropped rather than surfaced: a citation needs the text.
        if (!node) continue;
        if (!node.matnAr && !node.matnEn && !node.matnUr) continue;
        citable.push({ hit, node });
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

/**
 * May this narration reach an answer?
 *
 * Runs on the VECTOR MATCH, not on a hydrated narration — the grade, tier and
 * rung ride along in the payload precisely so a candidate can be rejected
 * before anything is spent on it: a reranker call, a hydration round trip.
 *
 * Those fields are a snapshot taken when the narration was enriched. That is
 * sound only because a change to any of them upstream clears the enrichment
 * marker and forces a re-derivation (`corpus/upsert.ts`). If that link is ever
 * broken, these go stale silently and an ungradeable narration becomes
 * citable — which is why the two live in the same module and say so.
 *
 * Note what is NOT checked: `gradeAssessed`. An unassessed grade does not
 * disqualify a narration — almost the whole corpus would vanish. It travels
 * with the citation instead, so the reader is told rather than the evidence
 * being hidden. See adr-007.
 */
export function gateMatch(hit: FusedHit): { ok: true } | { ok: false; why: string } {
  if (!RETRIEVAL_GRADE_FILTER.includes(hit.grade as Grade)) {
    return { ok: false, why: `grade ${hit.grade}` };
  }

  // Path tier over a pure vector hit is the hit's own tier. Computed through
  // `pathTier` regardless, so traversal extends the array rather than
  // introducing the concept — and a traversed narration reached through a
  // derived edge still fails here.
  if (pathTier([(hit.tier || "fed") as "sovereign" | "fed"]) !== "sovereign") {
    return { ok: false, why: "fed tier" };
  }

  if (!isCitableRung((hit.rung || "derived") as never)) {
    return { ok: false, why: `rung ${hit.rung}` };
  }

  return { ok: true };
}

/**
 * Reorder by relevance, keeping anything the reranker did not mention.
 *
 * A reranker that silently dropped candidates would turn a transport hiccup
 * into missing evidence, so unscored candidates stay in their fused order
 * BEHIND the scored ones. And a failed rerank is not a failed answer: the
 * fused order is serviceable, and losing a response because an optional
 * reordering step was unavailable is the worse outcome.
 */
async function rerankCitable(
  reranker: Reranker,
  question: string,
  citable: readonly { hit: FusedHit; node: HydratedHadith }[],
): Promise<{ hit: FusedHit; node: HydratedHadith }[]> {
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

export function toRetrieved(
  hit: Pick<FusedHit, "score" | "bestLanguage"> & { bestKind: FusedHit["bestKind"] | "words" | "reference" },
  node: HydratedHadith,
): RetrievedHadith {
  const text: Partial<Record<Language, string>> = {};
  if (node.matnAr) text.ar = node.matnAr;
  if (node.matnEn) text.en = node.matnEn;
  if (node.matnUr) text.ur = node.matnUr;

  // The isnad for the language that actually matched, falling back to any we
  // have. A chain shown beside a translation it does not belong to is worse
  // than no chain.
  const isnad =
    (hit.bestLanguage === "ar" ? node.isnadAr : null) ??
    (hit.bestLanguage === "ur" ? node.isnadUr : null) ??
    node.isnadEn ??
    node.isnadAr ??
    node.isnadUr;

  return {
    hadithId: node.hadithId as RetrievedHadith["hadithId"],
    reference: node.reference,
    collection: node.collection,
    ...(node.chapterName ? { chapterName: node.chapterName } : {}),
    grade: node.grade as Grade,
    gradeAssessed: node.gradeAssessed,
    // Per language, because each is checked independently upstream: the
    // English of a narration can be human-verified while its Urdu is only
    // machine-checked, and an answer quoting the Urdu must not inherit the
    // English's assurance. The level reported is the one for the language
    // that matched.
    ...(verificationFor(node, hit.bestLanguage)
      ? { verification: verificationFor(node, hit.bestLanguage)! }
      : {}),
    text,
    ...(isnad ? { isnadText: isnad } : {}),
    score: hit.score,
    via: { kind: "search", matched: hit.bestKind },
  };
}

function verificationFor(node: HydratedHadith, language: string): string | null {
  if (language === "ar") return node.verificationAr;
  if (language === "ur") return node.verificationUr;
  return node.verificationEn;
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
 * - **Reranking is optional.** With no `rerank` port, fusion is the whole
 *   ranking. Production sets one (see domain/retrieval.md); Urdu reranking is
 *   unvalidated.
 * - **No verse or tafsir retrieval.** The citation contract carries them and
 *   this searches only hadith vectors, so a question whose answer is a
 *   verse finds nothing.
 * - **No tuned weights.** `KIND_WEIGHTS` is an informed guess. It is the first
 *   thing the gold set should settle.
 *
 * Each is a real gap rather than a simplification, and none of them is hidden
 * behind a plausible-looking partial result.
 */
export { CANDIDATES_PER_KIND };
