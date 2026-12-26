/**
 * Reading the corpus.
 *
 * Three jobs that all used to be Cypher, and all of which are relational:
 * what still needs enriching, what a set of ids actually says, and what the
 * library holds. None of them is a traversal, which is why none of them
 * needed a graph.
 */

import { sql, type SQL } from "drizzle-orm";
import type { Database } from "../db/client.ts";

/**
 * An `IN (...)` list from a JS array.
 *
 * NOT `= ANY($1::text[])`. drizzle's `sql` template expands an array into a
 * TUPLE — `($1, $2, $3)` — so casting it to `text[]` fails with "cannot cast
 * type record to text[]". That error only appears once a query actually runs
 * with a non-empty list, which in this system means at the first retrieval
 * with results: hydration throws, the caller sees no narrations, and the
 * answer becomes a fluent "I have no verified sources on this".
 *
 * Caught by an end-to-end test rather than by review, which is the only way
 * this class of bug gets caught.
 */
function inList(values: readonly string[]): SQL {
  return sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );
}

/**
 * `AND col NOT IN (...)`, or nothing at all when there is nothing to exclude.
 *
 * An empty `NOT IN ()` is a syntax error rather than a no-op, and the empty
 * case is reachable: the first traversal of a query that retrieved nothing.
 */
function excludeClause(column: string, values: readonly string[]): SQL {
  if (values.length === 0) return sql``;
  return sql`AND ${sql.raw(column)} NOT IN (${inList([...values])})`;
}

/* ────────────────────────────────────────────────────────────────────────────
 * The enrichment work queue
 * ────────────────────────────────────────────────────────────────────────── */

export interface EnrichmentCandidate {
  hadithId: string;
  reference: string;
  collection: string;
  chapterName: string | null;
  /** Language code to text. Only the languages that have actually arrived. */
  matn: Record<string, string>;
  /** Carried through to the vector payload so the gate can run on a raw hit. */
  grade: string;
  gradeAssessed: boolean;
  rung: string;
  tier: string;
}

/**
 * Narrations with text but no enrichment at this version.
 *
 * This is the one query a vector store fundamentally cannot answer: it
 * enumerates what has NOT been derived yet, and a store of derived vectors
 * knows only what has. Any design that retires this table has to put this
 * somewhere, and "somewhere" is a table of narrations.
 *
 * The grade, tier and rung come back with it because the enrichment worker
 * writes them into the vector payload — that is what lets retrieval gate a
 * candidate before paying for a reranker call, without a lookup.
 */
export async function hadithNeedingEnrichment(
  db: Database,
  options: {
    collection?: string;
    chapterMatch?: string;
    version: string;
    limit: number;
    /**
     * Narrations to skip, in SQL rather than after the fact.
     *
     * Load-bearing. Selection is `ORDER BY hadith_id LIMIT n`, so it is the
     * same first n rows every time until one of them is marked done — and a
     * FAILED narration is never marked. The caller used to filter its failures
     * out of the returned page in memory, which cannot work: the page was
     * already full of them, so it came back empty and the run stopped.
     *
     * Measured 2026-11-22: 51 narrations whose enrichment came back failing
     * schema validation sorted ahead of everything else and halted a run with
     * 17,015 narrations still to do. The run reported "complete".
     */
    exclude?: readonly string[];
  },
): Promise<EnrichmentCandidate[]> {
  const rows = await db.execute<{
    hadith_id: string;
    reference: string;
    collection: string;
    chapter_name: string | null;
    grade: string;
    grade_assessed: boolean;
    rung: string;
    tier: string;
    matn: Record<string, string>;
  }>(sql`
    SELECT h.hadith_id,
           h.reference,
           h.collection,
           h.chapter_name,
           h.grade,
           h.grade_assessed,
           h.rung,
           h.tier,
           -- Languages that have arrived, as one object. A narration fills in
           -- its languages over months; a missing one is normal.
           jsonb_object_agg(t.language, t.matn) AS matn
      FROM hadiths h
      JOIN hadith_translations t ON t.hadith_id = h.hadith_id
     WHERE (${options.collection ?? null}::text IS NULL OR h.collection = ${options.collection ?? null})
       -- Scoped by kitab so a run can cover one topic rather than whichever
       -- narrations sort first. The operator knows "Fasting", not the exact
       -- upstream spelling, hence a case-insensitive substring.
       AND (${options.chapterMatch ?? null}::text IS NULL
            OR lower(coalesce(h.chapter_name, '')) LIKE '%' || lower(${options.chapterMatch ?? null}) || '%')
       -- Not already done at this version. A version bump re-selects
       -- everything, which is the intended way to re-derive after a prompt
       -- change. NULL means never enriched, or invalidated by a correction.
       AND (h.enrichment_version IS DISTINCT FROM ${options.version})
       ${excludeClause("h.hadith_id", options.exclude ?? [])}
     GROUP BY h.hadith_id
     ORDER BY h.hadith_id
     LIMIT ${options.limit}
  `);

  return rowsOf(rows).map((r) => ({
    hadithId: r.hadith_id,
    reference: r.reference,
    collection: r.collection,
    chapterName: r.chapter_name,
    matn: r.matn ?? {},
    grade: r.grade,
    gradeAssessed: r.grade_assessed,
    rung: r.rung,
    tier: r.tier,
  }));
}

/**
 * Mark a narration enriched.
 *
 * Written AFTER the vectors, always. A crash between the two leaves a
 * narration that is re-selected and redone — wasteful but correct. The
 * reverse order leaves one marked done with no vectors, which is silent and
 * unrecoverable without a version bump.
 */
export async function recordEnrichment(
  db: Database,
  hadithId: string,
  stored: { enrichmentVersion: string; model: string; producedAt: string; output: unknown },
): Promise<void> {
  await db.execute(sql`
    UPDATE hadiths
       SET enrichment_version = ${stored.enrichmentVersion},
           enrichment_model   = ${stored.model},
           enriched_at        = ${stored.producedAt}::timestamptz,
           enrichment_payload = ${JSON.stringify(stored.output)}::jsonb,
           updated_at         = now()
     WHERE hadith_id = ${hadithId}
  `);
}

/* ────────────────────────────────────────────────────────────────────────────
 * Hydration
 * ────────────────────────────────────────────────────────────────────────── */

export interface HydratedHadith {
  hadithId: string;
  reference: string;
  collection: string;
  chapterName: string | null;
  chapterKey: string | null;
  grade: string;
  gradeAssessed: boolean;
  rung: string;
  tier: string;
  matnAr: string | null;
  matnEn: string | null;
  matnUr: string | null;
  isnadAr: string | null;
  isnadEn: string | null;
  isnadUr: string | null;
  /** Per language, because each is checked independently upstream. */
  verificationAr: string | null;
  verificationEn: string | null;
  verificationUr: string | null;
}

/**
 * Load narrations behind a set of ids, in one query.
 *
 * One round trip rather than one per hit: a fused candidate list can hold
 * eighty narrations, and eighty round trips to render a page of evidence is
 * the kind of thing that only shows up under load.
 */
export async function hydrate(
  db: Database,
  hadithIds: readonly string[],
): Promise<Map<string, HydratedHadith>> {
  if (hadithIds.length === 0) return new Map();

  const rows = await db.execute<Record<string, string | boolean | null>>(sql`
    SELECT h.hadith_id, h.reference, h.collection, h.chapter_name, h.chapter_key,
           h.grade, h.grade_assessed, h.rung, h.tier,
           max(t.matn)         FILTER (WHERE t.language = 'ar') AS matn_ar,
           max(t.matn)         FILTER (WHERE t.language = 'en') AS matn_en,
           max(t.matn)         FILTER (WHERE t.language = 'ur') AS matn_ur,
           max(t.isnad)        FILTER (WHERE t.language = 'ar') AS isnad_ar,
           max(t.isnad)        FILTER (WHERE t.language = 'en') AS isnad_en,
           max(t.isnad)        FILTER (WHERE t.language = 'ur') AS isnad_ur,
           max(t.verification) FILTER (WHERE t.language = 'ar') AS verification_ar,
           max(t.verification) FILTER (WHERE t.language = 'en') AS verification_en,
           max(t.verification) FILTER (WHERE t.language = 'ur') AS verification_ur
      FROM hadiths h
      LEFT JOIN hadith_translations t ON t.hadith_id = h.hadith_id
     WHERE h.hadith_id IN (${inList([...hadithIds])})
     GROUP BY h.hadith_id
  `);

  const out = new Map<string, HydratedHadith>();
  for (const r of rowsOf(rows)) {
    const s = (k: string) => (r[k] == null ? null : String(r[k]));
    const id = String(r["hadith_id"]);
    out.set(id, {
      hadithId: id,
      reference: String(r["reference"]),
      collection: String(r["collection"]),
      chapterName: s("chapter_name"),
      chapterKey: s("chapter_key"),
      grade: String(r["grade"]),
      gradeAssessed: r["grade_assessed"] === true,
      rung: String(r["rung"]),
      tier: String(r["tier"]),
      matnAr: s("matn_ar"),
      matnEn: s("matn_en"),
      matnUr: s("matn_ur"),
      isnadAr: s("isnad_ar"),
      isnadEn: s("isnad_en"),
      isnadUr: s("isnad_ur"),
      verificationAr: s("verification_ar"),
      verificationEn: s("verification_en"),
      verificationUr: s("verification_ur"),
    });
  }
  return out;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Finding narrations without a vector (adr-028)
 *
 * Everything here reads the corpus itself, so it reaches narrations that have
 * not been enriched. Vector search cannot: on 2026-12-12 that was 11,207 of
 * 33,334, nearly all of Abu Dawood and Tirmidhi among them.
 *
 * All of it applies the same gate as a vector hit (`citable`), in SQL.
 * ────────────────────────────────────────────────────────────────────────── */

/** May be cited: graded acceptably, ours, and transmitted. See `gateMatch`. */
function citable(grades: readonly string[]): SQL {
  return sql`h.grade IN (${inList(grades)}) AND h.tier = 'sovereign' AND h.rung = 'transmitted'`;
}

/** Text search configuration per language; must match `ilmi_tsv` in 0011. */
const WORD_CONFIG: Record<"ar" | "en" | "ur", string> = { en: "english", ar: "arabic", ur: "simple" };

/**
 * Narrations whose text contains these words, best first.
 *
 * Every word must appear, in any form the stemmer knows ("neighbour" finds
 * "neighbors"). `ilmi_tsv(matn, language)` must stay written exactly as the
 * index in migration 0011 has it, or Postgres reads the whole table instead.
 */
export async function searchWords(
  db: Database,
  words: string,
  language: "ar" | "en" | "ur",
  options: { grades: readonly string[]; limit: number },
): Promise<string[]> {
  const config = sql.raw(`'pg_catalog.${WORD_CONFIG[language]}'::regconfig`);
  const whole = sql`websearch_to_tsquery(${config}, ilmi_fold(${words}, ${language}))`;
  // English words match by their beginning: the stemmer keeps "inherit" and
  // "inheritors" apart, and the hadith on neighbours says "inheritors". Four
  // letters or more, because a shorter beginning matches unrelated words.
  const query =
    language === "en"
      ? sql`regexp_replace((${whole})::text, '''([^'' ]{4,})''', '''\\1'':*', 'g')::tsquery`
      : whole;
  const rows = await db.execute<{ hadith_id: string }>(sql`
    SELECT h.hadith_id
      FROM hadith_translations t
      JOIN hadiths h ON h.hadith_id = t.hadith_id
     WHERE t.language = ${language}
       AND ilmi_tsv(t.matn, t.language) @@ ${query}
       AND ${citable(options.grades)}
     -- 1: damp by length, so a long narration that mentions the words in
     -- passing does not outrank a short one that is about them.
     ORDER BY ts_rank_cd(ilmi_tsv(t.matn, t.language), ${query}, 1) DESC, h.hadith_id
     LIMIT ${options.limit}
  `);
  return rowsOf(rows).map((r) => r.hadith_id);
}

/** Narrations named by collection and number, such as Bukhari 6014. */
export async function findByReference(
  db: Database,
  references: readonly { collection: string; number: string }[],
  options: { grades: readonly string[] },
): Promise<string[]> {
  if (references.length === 0) return [];
  const wanted = sql.join(
    references.map(
      (r) => sql`(lower(h.collection) LIKE ${`%${r.collection}%`} AND h.reference LIKE ${`% ${r.number}`})`,
    ),
    sql` OR `,
  );
  const rows = await db.execute<{ hadith_id: string }>(sql`
    SELECT h.hadith_id FROM hadiths h
     WHERE (${wanted}) AND ${citable(options.grades)}
     ORDER BY h.reference LIMIT 10
  `);
  return rowsOf(rows).map((r) => r.hadith_id);
}

/**
 * Narrations the compiler placed right beside these ones.
 *
 * Collections are arranged by subject down to a few narrations, so the ones
 * either side of a good match are often about the same thing, in words no
 * search would guess. Closest first.
 *
 * Replaces two hops that picked arbitrarily: any narration of the same kitab
 * and any by the same narrator, both ORDER BY id. A kitab can hold hundreds.
 */
export async function narrationsBeside(
  db: Database,
  hadithIds: readonly string[],
  options: { grades: readonly string[]; within: number; limit: number },
): Promise<string[]> {
  if (hadithIds.length === 0) return [];
  const number = (alias: string) => sql.raw(`substring(${alias}.reference from ' ([0-9]{1,6})$')::int`);
  const rows = await db.execute<{ hadith_id: string }>(sql`
    SELECT h.hadith_id, min(abs(${number("h")} - ${number("seed")})) AS distance
      FROM hadiths seed
      JOIN hadiths h ON h.chapter_key = seed.chapter_key
     WHERE seed.hadith_id IN (${inList([...hadithIds])})
       ${excludeClause("h.hadith_id", hadithIds)}
       AND ${citable(options.grades)}
       AND abs(${number("h")} - ${number("seed")}) <= ${options.within}
     GROUP BY h.hadith_id
     ORDER BY distance, h.hadith_id
     LIMIT ${options.limit}
  `);
  return rowsOf(rows).map((r) => r.hadith_id);
}

/* ────────────────────────────────────────────────────────────────────────────
 * The library
 * ────────────────────────────────────────────────────────────────────────── */

export interface CollectionHolding {
  name: string;
  hadithCount: number;
  translationCount: number;
  byLanguage: { ar: number; en: number; ur: number };
  chapterCount: number;
  enrichedCount: number;
  lastUpdatedAt: string | null;
}

/**
 * What the corpus holds, counted at request time.
 *
 * `enrichedCount` is the number that matters: a narration without vectors is
 * present and unreachable by retrieval, so reporting only the total would
 * promise more than the system can answer from.
 */
export async function librarySummary(db: Database): Promise<CollectionHolding[]> {
  const rows = await db.execute<Record<string, string | number | null>>(sql`
    SELECT h.collection AS name,
           count(DISTINCT h.hadith_id)::int AS hadith_count,
           count(t.*)::int AS translation_count,
           count(t.*) FILTER (WHERE t.language = 'ar')::int AS ar,
           count(t.*) FILTER (WHERE t.language = 'en')::int AS en,
           count(t.*) FILTER (WHERE t.language = 'ur')::int AS ur,
           count(DISTINCT h.chapter_key)::int AS chapter_count,
           count(DISTINCT h.hadith_id) FILTER (WHERE h.enrichment_version IS NOT NULL)::int
             AS enriched_count,
           max(h.updated_at) AS last_updated_at
      FROM hadiths h
      LEFT JOIN hadith_translations t ON t.hadith_id = h.hadith_id
     GROUP BY h.collection
     ORDER BY count(DISTINCT h.hadith_id) DESC, h.collection ASC
  `);

  return rowsOf(rows).map((r) => ({
    name: String(r["name"]),
    hadithCount: Number(r["hadith_count"] ?? 0),
    translationCount: Number(r["translation_count"] ?? 0),
    byLanguage: {
      ar: Number(r["ar"] ?? 0),
      en: Number(r["en"] ?? 0),
      ur: Number(r["ur"] ?? 0),
    },
    chapterCount: Number(r["chapter_count"] ?? 0),
    enrichedCount: Number(r["enriched_count"] ?? 0),
    lastUpdatedAt: r["last_updated_at"] == null ? null : new Date(String(r["last_updated_at"])).toISOString(),
  }));
}

/**
 * drizzle's `execute` returns a driver-shaped result and the shape differs by
 * driver: postgres.js hands back an array, node-postgres a `{ rows }` object.
 * Typed off the argument so each call site keeps its row type rather than
 * widening to `unknown` and losing every field name.
 */
function rowsOf<T>(result: { rows: T[] } | T[]): T[] {
  return Array.isArray(result) ? result : result.rows;
}
