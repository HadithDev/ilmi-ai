/**
 * What the library actually holds.
 *
 * The one honest answer to "what can this thing cite?". Every number comes
 * from counting nodes in the graph — not from the upstream corpus, not from
 * the sync ledger, not from a configuration file listing what we intend to
 * have. If a narration was sent but never arrived, it is absent here, which is
 * the entire point: this is what retrieval can reach.
 *
 * ── Narrations, not translations ───────────────────────────────────────────
 * Sahih Bukhari is ~7,185 narrations and ~21,028 translations — the same
 * hadith in Arabic, English and Urdu. A reader asking "how many ahadith do you
 * have" means the first. Both are returned, named unambiguously, because the
 * 3x gap turns one number into a different claim.
 */

import type { GraphClient } from "./driver.ts";

export interface CollectionHolding {
  /** Collection name, exactly as upstream spells it. */
  name: string;
  /** Distinct narrations. THE number a reader means by "ahadith". */
  hadithCount: number;
  /** Translations, summed across languages. Roughly 3x the above. */
  translationCount: number;
  /** Per language, so a half-translated book is visible as one. */
  byLanguage: { ar: number; en: number; ur: number };
  /** Kitabs/chapters represented. Zero where upstream had no chapter data. */
  chapterCount: number;
  /**
   * Narrations carrying embeddings.
   *
   * Separate from `hadithCount` because an unenriched narration is in the
   * graph and **unreachable by retrieval** — it has no vectors to match
   * against. Showing only the total would overstate what can be cited.
   */
  enrichedCount: number;
  /** Most recent write, ISO 8601. Null if the collection is somehow empty. */
  lastUpdatedAt: string | null;
}

/**
 * Per-collection holdings, largest first.
 *
 * One query rather than one per collection: the collection count is small now
 * and will stay small relative to narrations, but a per-collection round trip
 * would make the sources page O(books) network calls for no benefit.
 */
export async function librarySummary(graph: GraphClient): Promise<CollectionHolding[]> {
  const rows = await graph.read<{
    name: string;
    hadithCount: number;
    ar: number;
    en: number;
    ur: number;
    chapterCount: number;
    enrichedCount: number;
    lastUpdatedAt: string | null;
  }>(
    `
    MATCH (c:Collection)
    // OPTIONAL so a collection whose narrations have not arrived yet shows as
    // zero rather than vanishing. A book that is being ingested right now is
    // more informative on screen than a book that is simply missing.
    OPTIONAL MATCH (c)<-[:IN_COLLECTION]-(h:Hadith)
    WITH c,
         count(h) AS hadithCount,
         sum(CASE WHEN h.matn_ar IS NULL THEN 0 ELSE 1 END) AS ar,
         sum(CASE WHEN h.matn_en IS NULL THEN 0 ELSE 1 END) AS en,
         sum(CASE WHEN h.matn_ur IS NULL THEN 0 ELSE 1 END) AS ur,
         sum(CASE WHEN h.enrichmentVersion IS NULL THEN 0 ELSE 1 END) AS enrichedCount,
         max(h.updatedAt) AS lastUpdatedAt
    OPTIONAL MATCH (c)<-[:IN_COLLECTION]-(ch:Chapter)
    WITH c, hadithCount, ar, en, ur, enrichedCount, lastUpdatedAt,
         count(ch) AS chapterCount
    RETURN c.name AS name,
           hadithCount,
           ar, en, ur,
           chapterCount,
           enrichedCount,
           // Neo4j temporals do not survive JSON. Converted here so the
           // boundary carries a string and nothing downstream has to know.
           CASE WHEN lastUpdatedAt IS NULL THEN null ELSE toString(lastUpdatedAt) END
             AS lastUpdatedAt
    ORDER BY hadithCount DESC, name ASC
    `,
    {},
  );

  return rows.map((r) => ({
    name: r.name,
    hadithCount: Number(r.hadithCount ?? 0),
    translationCount: Number(r.ar ?? 0) + Number(r.en ?? 0) + Number(r.ur ?? 0),
    byLanguage: { ar: Number(r.ar ?? 0), en: Number(r.en ?? 0), ur: Number(r.ur ?? 0) },
    chapterCount: Number(r.chapterCount ?? 0),
    enrichedCount: Number(r.enrichedCount ?? 0),
    lastUpdatedAt: r.lastUpdatedAt ?? null,
  }));
}
