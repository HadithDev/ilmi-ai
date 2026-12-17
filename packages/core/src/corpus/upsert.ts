/**
 * Idempotent corpus writes — the ingestion path, in Postgres.
 *
 * Every function here can run twice on the same event and leave the corpus
 * identical. That is not a nicety: the feed redelivers after a retry, and the
 * whole corpus is replayed whenever enrichment improves. Ingestion that is not
 * idempotent turns a replay into a duplication.
 *
 * ── Why the version ledger moved here, and why that is safe ────────────────
 * The graph tracked applied versions ON the node, and its header gave the
 * reason: a ledger in another database would claim every event had already
 * been applied, and a rebuild would silently produce an empty graph.
 *
 * That argument still holds — and it now points HERE. This table is the source
 * of truth, not a derived index. The vector store is what gets rebuilt, and it
 * is rebuilt FROM these rows rather than from the upstream queue. So the
 * ledger sits beside the data it describes, which is where it was always
 * meant to be; it was only ever in the graph because the graph was the
 * corpus.
 *
 * The comparison runs inside the statement, never as a read-then-write in
 * application code: two workers handling redelivered events concurrently
 * would both pass a separate check and then both write.
 */

import { sql } from "drizzle-orm";
import type { TranslationSignedOff } from "@ilmi/contracts";
import type { Database } from "../db/client.ts";

/**
 * Apply a signed-off translation.
 *
 * Creates the narration on first sight and fills in one language. A hadith
 * whose languages arrive months apart is the normal case, not an edge case,
 * so this must never assume the row is new or that other languages exist.
 *
 * Returns false when the event was stale and nothing was written.
 */
export async function upsertTranslation(
  db: Database,
  event: TranslationSignedOff,
): Promise<boolean> {
  const { hadith, language, version } = event;
  const chapter = hadith.chapter;

  // `?? null` on every optional field. The historical trap was the bolt
  // driver dropping `undefined` map entries; node-postgres would instead send
  // nothing and leave the column at its previous value, which is a quieter
  // and worse version of the same bug.
  const chapterKey = chapter?.name ? `${hadith.collection}::${chapter.name}` : null;

  await db.execute(sql`
    INSERT INTO hadiths (
      hadith_id, reference, collection, chapter_name, chapter_key, chapter_number,
      grade, grade_assessed, rung, tier, updated_at
    ) VALUES (
      ${hadith.hadithId}, ${hadith.reference}, ${hadith.collection},
      ${chapter?.name ?? null}, ${chapterKey}, ${chapter?.number ?? null},
      ${hadith.grade}, ${hadith.gradeAssessed ?? false}, 'transmitted', 'sovereign', now()
    )
    ON CONFLICT (hadith_id) DO UPDATE SET
      reference      = excluded.reference,
      collection     = excluded.collection,
      chapter_name   = excluded.chapter_name,
      chapter_key    = excluded.chapter_key,
      chapter_number = excluded.chapter_number,
      grade          = excluded.grade,
      grade_assessed = excluded.grade_assessed,
      updated_at     = now()
  `);

  // The compare-and-set. The condition makes the staleness check and the
  // write ONE statement, which is the primitive a vector store cannot offer and
  // the reason this ledger cannot live beside the vectors.
  //
  // A newer version always applies. The SAME version applies too when only the
  // verification differs: upstream's human sign-off changes no text, so it
  // does not move `version`, and a strictly-greater guard discarded every
  // sign-off that arrived after the text. Measured 2026-12-17: ~14,500
  // translations human-verified upstream still read `ai_checked` here, so
  // answers understated their own evidence. A redelivery of the same event is
  // still a no-op, because nothing differs.
  //
  // `prev` is read from the statement's snapshot, i.e. before the update, so
  // `text_changed` compares the old matn with the new one.
  const applied = await db.execute(sql`
    WITH prev AS (
      SELECT matn FROM hadith_translations
       WHERE hadith_id = ${hadith.hadithId} AND language = ${language}
    )
    INSERT INTO hadith_translations (
      hadith_id, language, matn, isnad, version, verification, signed_off_by, updated_at
    ) VALUES (
      ${hadith.hadithId}, ${language}, ${event.text}, ${event.isnadText ?? null},
      ${version}, ${event.provenance.verification}, ${event.provenance.signedOffBy ?? null}, now()
    )
    ON CONFLICT (hadith_id, language) DO UPDATE SET
      matn          = excluded.matn,
      isnad         = excluded.isnad,
      version       = excluded.version,
      verification  = excluded.verification,
      signed_off_by = excluded.signed_off_by,
      updated_at    = now()
    WHERE excluded.version > hadith_translations.version
       OR (excluded.version = hadith_translations.version
           AND (excluded.verification  IS DISTINCT FROM hadith_translations.verification
             OR excluded.signed_off_by IS DISTINCT FROM hadith_translations.signed_off_by))
    RETURNING hadith_id,
              hadith_translations.matn IS DISTINCT FROM (SELECT matn FROM prev) AS text_changed
  `);

  const rows = rowsOf<{ hadith_id: string; text_changed: boolean }>(applied as never);
  const wrote = rows.length > 0;

  // A changed text invalidates the derived vectors. Clearing the marker is
  // what puts the narration back on the enrichment queue — without it, a
  // correction upstream would be stored and then never re-derived, and the
  // answer would keep quoting superseded wording with nothing failing.
  //
  // A sign-off alone does not: the vectors carry no verification level, and
  // re-enriching ~14,500 narrations because a scholar read them would buy
  // nothing for the money.
  if (rows.some((r) => r.text_changed)) {
    await db.execute(sql`
      UPDATE hadiths SET enrichment_version = NULL, updated_at = now()
      WHERE hadith_id = ${hadith.hadithId}
    `);
  }

  return wrote;
}

/**
 * Withdraw one language of a narration.
 *
 * The text is removed rather than flagged: a retracted translation that is
 * still readable is still quotable. The narration itself survives while any
 * language remains, because the others were signed off independently.
 */
export async function retractTranslation(
  db: Database,
  hadithId: string,
  language: string,
): Promise<boolean> {
  const removed = await db.execute(sql`
    DELETE FROM hadith_translations
    WHERE hadith_id = ${hadithId} AND language = ${language}
    RETURNING hadith_id
  `);
  if (rowCount(removed) === 0) return false;

  // Re-derivation is required, not optional: the enrichment payload was
  // generated from text that no longer exists, and its generated questions
  // are still perfectly good matches pointing at withdrawn wording.
  await db.execute(sql`
    UPDATE hadiths SET enrichment_version = NULL, updated_at = now()
    WHERE hadith_id = ${hadithId}
  `);

  // A narration with no languages left has nothing citable about it.
  await db.execute(sql`
    DELETE FROM hadiths h
    WHERE h.hadith_id = ${hadithId}
      AND NOT EXISTS (SELECT 1 FROM hadith_translations t WHERE t.hadith_id = h.hadith_id)
  `);

  return true;
}

/** drizzle's execute returns a driver-shaped result; both shapes appear. */
function rowsOf<T>(result: { rows: T[] } | T[]): T[] {
  return Array.isArray(result) ? result : result.rows;
}

/** drizzle's execute returns a driver-shaped result; both shapes appear. */
function rowCount(result: unknown): number {
  const r = result as { rowCount?: number; length?: number; rows?: unknown[] };
  return r?.rowCount ?? r?.rows?.length ?? r?.length ?? 0;
}
