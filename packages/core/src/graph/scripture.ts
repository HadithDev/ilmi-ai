/**
 * Scripture projections — Qur'an, tafsir, and the edges between corpora.
 *
 * Same discipline as `upsert.ts`: every write is idempotent and guarded by a
 * version marker held **on the node**, so a redelivery is a no-op and a replay
 * after an enrichment change rebuilds rather than duplicates.
 *
 * What is different here is that these nodes carry the epistemic ladder. A
 * Verse is `revelation`; a TafsirSection is `interpretation` and can never be
 * promoted, however well sourced it is. Retrieval reads those properties to
 * decide what an answer may *say*, not merely what it may show — which is why
 * they are written on every node rather than inferred from the label at query
 * time.
 */

import type {
  TafsirPublished,
  VerseHadithLinked,
  VersePublished,
} from "@ilmi/contracts";
import type { GraphClient } from "./driver.ts";

/**
 * Outcome of a projection.
 *
 * `held` is not a failure. A verse-hadith link whose hadith has not been
 * signed off yet is the normal case — measured 2026-11-08, only 171 of the
 * 1,736 linked hadith are currently publishable — and the upstream feed will
 * deliver the rest over months. Collapsing that into an error would make the
 * dead-letter queue useless by filling it with routine waiting.
 */
export type ProjectionResult = "applied" | "stale" | "held";

/* ────────────────────────────────────────────────────────────────────────────
 * Qur'an
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Project one verse.
 *
 * The Arabic goes in `textUthmani`; translations go in separate, clearly named
 * properties. They are deliberately not interchangeable — a retrieval path
 * that quoted `translationEn` as the verse would be presenting a translator's
 * English as revelation, and the property names are the last line of defence
 * against that happening by accident.
 *
 * The Surah node exists so that "what does Surah An-Nisa say about…" is a
 * traversal rather than a string match, and so verses have somewhere to hang
 * when the question is structural.
 */
export async function upsertVerse(
  graph: GraphClient,
  event: VersePublished,
): Promise<ProjectionResult> {
  const rows = await graph.write<{ applied: boolean }>(
    `
    MERGE (v:Verse { verseKey: $verseKey })
      ON CREATE SET v.createdAt = datetime()

    WITH v, coalesce(v.version, -1) AS appliedVersion
    WHERE $version > appliedVersion

    SET v.surah          = $surah,
        v.ayah           = $ayah,
        v.textUthmani    = $textUthmani,
        v.textSimple     = $textSimple,
        v.textIndoPak    = $textIndoPak,
        v.translationEn  = $translationEn,
        v.translationUr  = $translationUr,
        v.juz            = $juz,
        v.hizb           = $hizb,
        v.ruku           = $ruku,
        v.page           = $page,
        v.sajdah         = $sajdah,
        v.version        = $version,
        // The ladder, written explicitly. A Verse is the one node type in the
        // graph that may be quoted as the text itself.
        v.rung           = $rung,
        v.tier           = $tier,
        v.reviewState    = $reviewState,
        v.updatedAt      = datetime()

    MERGE (s:Surah { number: $surah })
    MERGE (v)-[:IN_SURAH]->(s)

    RETURN true AS applied
    `,
    {
      verseKey: event.verseKey,
      surah: event.surah,
      ayah: event.ayah,
      textUthmani: event.textUthmani,
      textSimple: event.textSimple ?? null,
      textIndoPak: event.textIndoPak ?? null,
      translationEn: event.translations.en ?? null,
      translationUr: event.translations.ur ?? null,
      juz: event.juz ?? null,
      hizb: event.hizb ?? null,
      ruku: event.ruku ?? null,
      page: event.page ?? null,
      sajdah: event.sajdah ?? null,
      version: event.version,
      rung: event.provenance.rung,
      tier: event.provenance.tier,
      reviewState: event.provenance.reviewState,
    },
  );

  return rows.length > 0 ? "applied" : "stale";
}

/* ────────────────────────────────────────────────────────────────────────────
 * Tafsir
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Project one section of commentary.
 *
 * Returns `held` when the verse is not in the graph yet. That is a real
 * ordering requirement rather than a race to paper over: **publish the Qur'an
 * before the tafsir.** The Qur'an is 6,236 complete rows and loads in seconds,
 * so the ordering costs nothing — whereas MERGE-ing a placeholder Verse here
 * would create a node that has a key, no text, and every appearance of being
 * scripture.
 *
 * The edition is a node, not a property, because attribution is load-bearing:
 * `interpretation` may only be cited *with* the name of the scholar whose
 * reading it is, and a traversal that cannot reach the edition cannot satisfy
 * that. It also makes "show me only Ibn Kathir" a filter rather than a scan.
 */
export async function upsertTafsir(
  graph: GraphClient,
  event: TafsirPublished,
): Promise<ProjectionResult> {
  const rows = await graph.write<{ applied: boolean }>(
    `
    MATCH (v:Verse { verseKey: $verseKey })

    MERGE (e:TafsirEdition { editionId: $editionId })
      SET e.name     = $editionName,
          e.author   = $editionAuthor,
          e.language = $editionLanguage,
          // The edition inherits the rung of what it contains: naming a
          // commentary does not make it less of an interpretation.
          e.rung     = $rung,
          e.tier     = $tier

    MERGE (t:TafsirSection { sectionId: $sectionId })
      ON CREATE SET t.createdAt = datetime()

    WITH v, e, t, coalesce(t.version, -1) AS appliedVersion
    WHERE $version > appliedVersion

    SET t.verseKey     = $verseKey,
        t.sectionTitle = $sectionTitle,
        t.content      = $content,
        t.language     = $language,
        t.order        = $order,
        t.version      = $version,
        t.rung         = $rung,
        t.tier         = $tier,
        // 'imported' means nobody has read this. It is the honest state of all
        // 93,156 sections today and must survive into retrieval, where it is
        // the difference between "Ibn Kathir holds" and "Islam says".
        t.reviewState  = $reviewState,
        t.updatedAt    = datetime()

    MERGE (t)-[:COMMENTS_ON]->(v)
    MERGE (t)-[:FROM_EDITION]->(e)

    RETURN true AS applied
    `,
    {
      verseKey: event.verseKey,
      sectionId: event.sectionId,
      editionId: event.edition.editionId,
      editionName: event.edition.name,
      editionAuthor: event.edition.author ?? null,
      editionLanguage: event.edition.language,
      sectionTitle: event.sectionTitle ?? null,
      content: event.content,
      language: event.language,
      order: event.order,
      version: event.version,
      rung: event.provenance.rung,
      tier: event.provenance.tier,
      reviewState: event.provenance.reviewState,
    },
  );

  if (rows.length > 0) return "applied";

  // Zero rows means either a stale version or a missing verse, and the two call
  // for opposite responses — drop it, or wait for the Qur'an to land. One extra
  // read is worth not conflating them.
  const exists = await graph.read<{ n: number }>(
    `MATCH (v:Verse { verseKey: $verseKey }) RETURN count(v) AS n`,
    { verseKey: event.verseKey },
  );
  return (exists[0]?.n ?? 0) > 0 ? "stale" : "held";
}

/** Remove withdrawn commentary, and its vectors with it. */
export async function retractTafsir(graph: GraphClient, sectionId: string): Promise<void> {
  await graph.write(
    `
    MATCH (t:TafsirSection { sectionId: $sectionId })
    OPTIONAL MATCH (t)-[:HAS_EMBEDDING]->(e:Embedding)
    DETACH DELETE e, t
    `,
    { sectionId },
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * Cross-corpus edges
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Link a hadith to the verse it bears on.
 *
 * **Structural, from upstream's own table — never derived here.** The
 * distinction is the difference between an answer that grounds guidance in
 * revelation and one that grounds it in a similarity score, and only the first
 * is honest. A model-proposed verse-hadith edge would be `derived`, would make
 * every path through it uncitable, and is therefore not worth creating.
 *
 * Returns `held` when either endpoint is absent. Expected and frequent: most
 * linked hadith have not been signed off yet.
 */
export async function linkVerseHadith(
  graph: GraphClient,
  event: VerseHadithLinked,
): Promise<ProjectionResult> {
  const rows = await graph.write<{ applied: boolean }>(
    `
    MATCH (h:Hadith { hadithId: $hadithId })
    MATCH (v:Verse  { verseKey: $verseKey })

    MERGE (h)-[r:REFERENCES_VERSE { linkId: $linkId }]->(v)
      ON CREATE SET r.createdAt = datetime()

    WITH r, coalesce(r.version, -1) AS appliedVersion
    WHERE $version > appliedVersion

    SET r.version = $version,
        // Tier A: asserted upstream, so a path through this edge stays citable.
        r.tier    = $tier,
        r.rung    = $rung

    RETURN true AS applied
    `,
    {
      hadithId: event.hadithId,
      verseKey: event.verseKey,
      linkId: event.linkId,
      version: event.version,
      tier: event.provenance.tier,
      rung: event.provenance.rung,
    },
  );

  if (rows.length > 0) return "applied";

  const present = await graph.read<{ h: number; v: number }>(
    `
    OPTIONAL MATCH (h:Hadith { hadithId: $hadithId })
    OPTIONAL MATCH (v:Verse  { verseKey: $verseKey })
    RETURN count(DISTINCT h) AS h, count(DISTINCT v) AS v
    `,
    { hadithId: event.hadithId, verseKey: event.verseKey },
  );
  const row = present[0];
  return row && row.h > 0 && row.v > 0 ? "stale" : "held";
}

/** Remove a withdrawn verse-hadith link. */
export async function unlinkVerseHadith(graph: GraphClient, linkId: string): Promise<void> {
  await graph.write(`MATCH ()-[r:REFERENCES_VERSE { linkId: $linkId }]->() DELETE r`, { linkId });
}
