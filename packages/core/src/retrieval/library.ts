/**
 * Searching the library — wide first, then one careful ranking (adr-028).
 *
 * A round takes everything the planner wants tried and runs it at once:
 *
 *   by meaning   each phrasing against the four vector kinds
 *   by word      each set of words against the text itself, in its language
 *   by name      "Bukhari 6014" looked up, never guessed at
 *   by place     narrations beside ones already accepted (`beside`)
 *
 * The lists are merged by rank, and a cross-encoder then reads the best of
 * them against the QUESTION. That is the difference from searching each
 * phrasing separately: there, every phrasing ranked its own results against
 * itself, so a loose phrasing's best hit took a place from a tight one's
 * second, and nothing ever compared the two.
 */

import type { Language, VectorKind } from "@ilmi/contracts";
import type { Database } from "../db/client.ts";
import { findByReference, hydrate, narrationsBeside, searchWords, type HydratedHadith } from "../corpus/queries.ts";
import type { VectorStore } from "../vectors/types.ts";
import type { Reranker } from "../rerank/types.ts";
import { fuse, type FusedHit, type KindHit } from "./fuse.ts";
import { CANDIDATES_PER_KIND, RetrievalError, gateMatch, toRetrieved } from "./retriever.ts";
import { RETRIEVAL_GRADE_FILTER, type RetrievedHadith } from "./types.ts";

export interface WordQuery {
  language: Language;
  words: string;
}

export interface HadithReference {
  /** A fragment of the collection's name, lower case: "bukhari". */
  collection: string;
  number: string;
}

export interface LibraryQuery {
  /** What the candidates are ranked against: the reader's question. */
  question: string;
  language: Language;
  /** Searched by meaning. */
  phrasings: readonly string[];
  /** Searched by word. All words of one entry must appear together. */
  words?: readonly WordQuery[];
  references?: readonly HadithReference[];
  /** Also consider narrations placed beside these in their book. */
  beside?: readonly string[];
  /** Already read; not wanted again. */
  exclude?: readonly string[];
  limit: number;
}

export interface LibraryResult {
  hadiths: RetrievedHadith[];
  /** Distinct narrations considered, before ranking cut them down. */
  considered: number;
  /** False when no ranker is configured or its call failed, so the order is
   *  by agreement between searches only. */
  ranked: boolean;
}

export interface Library {
  search(query: LibraryQuery): Promise<LibraryResult>;
}

export interface LibraryDeps {
  db: Database;
  vectors: VectorStore;
  /** All phrasings in one call. Must be the model that made the stored vectors. */
  embed: (texts: readonly string[]) => Promise<number[][]>;
  rerank?: Reranker;
}

/** Results taken from each word search. */
const WORD_HITS = 25;
/** How far either side of an accepted narration to look, and how many to take. */
const BESIDE_WITHIN = 3;
const BESIDE_LIMIT = 12;
/** Read by the ranker. The published gains of reranking come from giving it a
 *  wide pool (150 in Anthropic's contextual-retrieval test); this is as wide
 *  as stays under about a second and half a cent. */
const RANK_POOL = 60;
/** Reciprocal-rank constant, as in `fuse.ts`. */
const K = 60;

interface Candidate {
  hit: Pick<FusedHit, "score" | "bestLanguage"> & { bestKind: FusedHit["bestKind"] | "words" | "reference" };
  /** Reached only by its place in the book, so the trail can say so. */
  beside: boolean;
}

export function createLibrary(deps: LibraryDeps): Library {
  const grades = RETRIEVAL_GRADE_FILTER;

  async function byMeaning(phrasings: readonly string[]): Promise<FusedHit[][]> {
    if (phrasings.length === 0) return [];
    const embedded = await deps.embed(phrasings);
    return Promise.all(
      embedded.map(async (vector) => {
        const kinds: VectorKind[] = ["question", "scenario", "matn", "summary"];
        const lists = Object.fromEntries(
          await Promise.all(
            kinds.map(async (kind) => [kind, await deps.vectors.search(kind, vector, CANDIDATES_PER_KIND)] as const),
          ),
        ) as Partial<Record<VectorKind, KindHit[]>>;
        return fuse(lists).filter((hit) => gateMatch(hit).ok);
      }),
    );
  }

  return {
    async search(query) {
      const phrasings = [...new Set(query.phrasings.map((p) => p.trim()).filter(Boolean))];
      const words = (query.words ?? []).filter((w) => w.words.trim());

      // Each way of searching may fail on its own. Losing one is a narrower
      // search; losing all of them is an outage and must not read as "the
      // library is silent on this".
      const [meaning, wordLists, named, beside] = await Promise.all([
        attempt(byMeaning(phrasings)),
        Promise.all(
          words.map((w) => attempt(searchWords(deps.db, w.words, w.language, { grades, limit: WORD_HITS }))),
        ),
        attempt(findByReference(deps.db, query.references ?? [], { grades })),
        attempt(narrationsBeside(deps.db, query.beside ?? [], { grades, within: BESIDE_WITHIN, limit: BESIDE_LIMIT })),
      ]);
      const tried = [meaning, ...wordLists, named, beside];
      const failure = tried.find((r) => !r.ok);
      for (const r of tried) {
        if (!r.ok) console.warn(JSON.stringify({ level: "warn", message: "one way of searching failed", error: String(r.error).slice(0, 300) }));
      }
      if (failure && !failure.ok && !meaning.ok && !wordLists.some((r) => r.ok)) {
        throw failure.error instanceof Error ? failure.error : new RetrievalError("search failed");
      }

      const skip = new Set(query.exclude ?? []);
      const found = new Map<string, Candidate>();
      const add = (id: string, rank: number, candidate: Omit<Candidate, "hit"> & { hit: Omit<Candidate["hit"], "score"> }) => {
        if (skip.has(id)) return;
        const points = 1 / (K + rank + 1);
        const existing = found.get(id);
        if (existing) {
          existing.hit.score += points;
          existing.beside &&= candidate.beside;
          return;
        }
        found.set(id, { ...candidate, hit: { ...candidate.hit, score: points } });
      };

      for (const list of meaning.ok ? meaning.value : []) {
        list.forEach((hit, i) => add(hit.hadithId, i, { hit: { bestKind: hit.bestKind, bestLanguage: hit.bestLanguage }, beside: false }));
      }
      wordLists.forEach((list, n) => {
        const language = words[n]!.language;
        for (const [i, id] of (list.ok ? list.value : []).entries()) {
          add(id, i, { hit: { bestKind: "words", bestLanguage: language }, beside: false });
        }
      });
      for (const [i, id] of (beside.ok ? beside.value : []).entries()) {
        add(id, i, { hit: { bestKind: "words", bestLanguage: query.language }, beside: true });
      }

      // Asked for by name, so it is not ranked against anything: it leads.
      const byName = (named.ok ? named.value : []).filter((id) => !skip.has(id));
      const pool = [...found.entries()]
        .filter(([id]) => !byName.includes(id))
        .sort((a, b) => b[1].hit.score - a[1].hit.score)
        .slice(0, RANK_POOL);
      // Places beside an accepted narration score low by construction (one
      // list, no agreement), so they are kept rather than cut before ranking.
      for (const entry of found) {
        if (entry[1].beside && !pool.includes(entry) && !byName.includes(entry[0])) pool.push(entry);
      }

      const nodes = await hydrate(deps.db, [...byName, ...pool.map(([id]) => id)]);
      const readable = pool.flatMap(([id, candidate]) => {
        const node = nodes.get(id);
        return node && textFor(node, query.language) ? [{ id, candidate, node }] : [];
      });

      const { order, ranked } = await rank(query, readable);

      const leading = byName.flatMap((id) => {
        const node = nodes.get(id);
        return node && textFor(node, query.language)
          ? [toRetrieved({ score: 1, bestKind: "reference", bestLanguage: query.language }, node)]
          : [];
      });
      return {
        hadiths: [
          ...leading,
          ...order.map(({ candidate, node }) => {
            const hadith = toRetrieved(candidate.hit, node);
            return candidate.beside && query.beside?.[0]
              ? {
                  ...hadith,
                  via: {
                    kind: "traversal" as const,
                    from: query.beside[0] as RetrievedHadith["hadithId"],
                    edge: "beside it in the book",
                    // The compiler's own arrangement, not something we inferred.
                    status: "verified" as const,
                  },
                }
              : hadith;
          }),
        ].slice(0, query.limit),
        considered: found.size + byName.length,
        ranked,
      };
    },
  };

  /** Rank by reading each narration against the question. */
  async function rank<T extends { id: string; node: HydratedHadith }>(
    query: LibraryQuery,
    pool: T[],
  ): Promise<{ order: T[]; ranked: boolean }> {
    if (!deps.rerank || pool.length <= 1) return { order: pool, ranked: false };
    try {
      const results = await deps.rerank.rerank(
        query.question,
        // The narration itself. It used to be the text that matched, which for
        // most hits is a question our own enrichment wrote: ranking that finds
        // the best-worded generated question, not the best evidence.
        pool.map(({ id, node }) => ({ id, text: textFor(node, query.language)! })),
      );
      if (results.length === 0) return { order: pool, ranked: false };
      const relevance = new Map(results.map((r) => [r.id, r.relevance]));
      const order = [...pool].sort((a, b) => (relevance.get(b.id) ?? -1) - (relevance.get(a.id) ?? -1));
      return { order, ranked: true };
    } catch (error) {
      // An optional ordering step must not cost the answer. Said in the log,
      // because an unranked result looks exactly like a badly ranked one.
      console.warn(JSON.stringify({ level: "warn", message: "ranking failed, keeping search order", error: String(error).slice(0, 300) }));
      return { order: pool, ranked: false };
    }
  }
}

/** The narration in the question's language where we hold it, with its chapter. */
function textFor(node: HydratedHadith, language: Language): string | null {
  const own = { ar: node.matnAr, en: node.matnEn, ur: node.matnUr }[language];
  const text = own ?? node.matnEn ?? node.matnAr ?? node.matnUr;
  if (!text) return null;
  return node.chapterName ? `${node.chapterName}. ${text}` : text;
}

type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

function attempt<T>(work: Promise<T>): Promise<Attempt<T>> {
  return work.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * References in a question
 * ────────────────────────────────────────────────────────────────────────── */

const COLLECTIONS: [RegExp, string][] = [
  [/bukh[aā]r[iī]|بخار[يیى]/iu, "bukhari"],
  [/muslim|مسلم/iu, "muslim"],
  [/d[aā]w[uo]+d|داو+د|داؤد/iu, "daw"],
  [/tirmi[dz]h?i|ترمذ[يیى]/iu, "tirmi"],
  [/nas[aā]['’]?i|نسائ[يیى]/iu, "nasa"],
  [/m[aā]jah?|ماج[هةہ]/iu, "majah"],
];

/**
 * "Sahih Bukhari 6014" and its like, read by rule rather than by a model.
 *
 * A number is exact and a model may misremember one. Only a number within a
 * few words after a collection's name counts, so "7 deadly sins in Muslim" is
 * not read as Muslim 7.
 */
export function referencesIn(question: string): HadithReference[] {
  const text = question.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));
  const out: HadithReference[] = [];
  for (const [name, collection] of COLLECTIONS) {
    const pattern = new RegExp(`(?:${name.source})(?:[\\s,]+(?:hadith|no\\.?|number|حديث|حدیث|رقم|نمبر))*\\s*[:#]?\\s*(\\d{1,5})(?!\\d)`, "giu");
    for (const m of text.matchAll(pattern)) out.push({ collection, number: String(Number(m[1])) });
  }
  return out;
}
