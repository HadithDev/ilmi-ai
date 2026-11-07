/**
 * Batched graph writes — the path that makes a 900,000-row corpus feasible.
 *
 * `upsertTranslation` writes one event per round trip, which is the right
 * shape for live traffic off a queue: the unit of failure is the message, and
 * a message that fails should not take 499 healthy ones with it.
 *
 * It is the wrong shape for a backfill. Measured on the local stack, one write
 * per event runs at roughly 100/sec — 22 minutes for the 129,363 translations
 * currently at upstream's terminal stage, and around 2.5 hours for the
 * ~900,000 the corpus is heading toward at 300,000 narrations in three
 * languages. Most of that is round trips, not work.
 *
 * So this module does the same writes under one `UNWIND`. Same guarantees —
 * idempotent, version-guarded per row, identical property layout — because a
 * backfill that wrote a subtly different shape from the live path would
 * produce a corpus that depended on which route each row happened to take.
 *
 * The version guard survives batching because Neo4j 5 evaluates
 * `SET n[expr] = value` per row, so each event carries its own property keys
 * and is compared against its own applied version. Verified against 5.26
 * before this was written rather than assumed.
 */

import type { Narrator, TranslationSignedOff } from "@ilmi/contracts";
import type { GraphClient } from "./driver.ts";

/**
 * How many events go in one transaction.
 *
 * 500 is a deliberate middle. Larger batches keep improving throughput until
 * the transaction's memory footprint starts to matter, but they also widen the
 * blast radius: a single bad row rolls back everything beside it, and the
 * retry has to redo work that had already succeeded. 500 keeps a rollback
 * cheap enough to simply retry, while cutting round trips by ~500x.
 */
export const DEFAULT_BATCH_SIZE = 500;

export interface BatchOptions {
  /**
   * Apply every event regardless of its version.
   *
   * The version guard exists to discard redeliveries and out-of-order
   * messages, and for live traffic that is exactly right. It is wrong for a
   * **deliberate re-derivation** — the operation this system is designed
   * around, since the corpus is replayed whenever enrichment improves or a
   * property is added to the projection. There, every event arrives at the
   * version already applied, the guard discards all of them, and the replay
   * silently does nothing.
   *
   * Found the hard way: adding `verification` to the projection left 7,567
   * already-loaded texts without it, unreachable by any replay, because each
   * event's version matched what was stored. The graph is derived and
   * disposable, so the alternative was to drop and reload — which works, and
   * is a poor answer when the cause is "we added a property".
   *
   * So this is the escape hatch, and it is deliberately not the default: a
   * caller has to say it meant to overwrite. Versions still get written, so a
   * forced pass leaves the graph in the same state a fresh load would.
   */
  force?: boolean;
}

export interface BatchResult {
  /** Events whose version was newer and which therefore wrote. */
  applied: number;
  /** Events discarded as replays or out-of-order. Expected, not an error. */
  stale: number;
}

/** One event flattened into the shape the Cypher below consumes. */
interface BatchRow {
  hadithId: string;
  translationId: string;
  version: number;
  grade: string;
  gradeAssessed: boolean;
  verification: string;
  reference: string;
  collection: string;
  chapterName: string | null;
  chapterNameArabic: string | null;
  chapterNumber: number | null;
  chapterSource: string | null;
  chapterKey: string | null;
  text: string;
  isnadText: string | null;
  signedOffBy: string | null;
  matnKey: string;
  isnadKey: string;
  versionKey: string;
  signedOffKey: string;
  narrators: readonly Narrator[];
}

function toRow(event: TranslationSignedOff): BatchRow {
  const { hadith, language } = event;
  const chapter = hadith.chapter;
  const chapterName = chapter?.name ?? hadith.chapterName ?? null;

  return {
    hadithId: hadith.hadithId,
    translationId: event.translationId,
    version: event.version,
    grade: hadith.grade,
    gradeAssessed: hadith.gradeAssessed,
    verification: event.provenance.verification,
    reference: hadith.reference,
    collection: hadith.collection,
    chapterName,
    chapterNameArabic: chapter?.nameArabic ?? null,
    chapterNumber: chapter?.number ?? null,
    chapterSource: chapter?.source ?? (hadith.chapterName ? "chapterName" : null),
    // Scoped by collection — "The Book Of Fasting" exists in several
    // collections and they are different kitabs with different contents.
    chapterKey: chapterName ? `${hadith.collection}::${chapterName}` : null,
    text: event.text,
    isnadText: event.isnadText ?? null,
    signedOffBy: event.provenance.signedOffBy ?? null,
    matnKey: `matn_${language}`,
    isnadKey: `isnad_${language}`,
    versionKey: `version_${language}`,
    signedOffKey: `signedOffBy_${language}`,
    narrators: hadith.narrators,
  };
}

/**
 * Apply many signed-off translations in one transaction.
 *
 * Returns counts rather than per-event outcomes. The caller is a backfill
 * reporting progress over hundreds of thousands of rows, and a per-event
 * result array at that scale is memory spent to produce a log nobody reads.
 *
 * Events for the same hadith in the same batch are safe: each one touches a
 * different language's properties, and Cypher applies the rows in order within
 * the transaction.
 */
export async function upsertTranslationBatch(
  graph: GraphClient,
  events: readonly TranslationSignedOff[],
  options: BatchOptions = {},
): Promise<BatchResult> {
  if (events.length === 0) return { applied: 0, stale: 0 };

  const rows = events.map(toRow);

  const applied = await graph.write<{ translationId: string }>(
    `
    UNWIND $rows AS row

    MERGE (h:Hadith { hadithId: row.hadithId })
      ON CREATE SET h.createdAt = datetime()

    WITH h, row, coalesce(h[row.versionKey], -1) AS appliedVersion
    // Equal versions are redeliveries, not updates. Filtering here rather than
    // in application code means two workers racing on the same row both lose
    // the comparison instead of both passing a separate read-then-write.
    //
    // $force bypasses it for a deliberate re-derivation; see BatchOptions.
    WHERE $force OR row.version > appliedVersion

    SET h.grade          = row.grade,
        h.gradeAssessed  = row.gradeAssessed,
        h.reference      = row.reference,
        h.collection     = row.collection,
        h.chapterName    = row.chapterName,
        h.rung           = 'transmitted',
        h.tier           = 'sovereign',
        h.updatedAt      = datetime(),
        h[row.matnKey]     = row.text,
        h[row.isnadKey]    = row.isnadText,
        h[row.versionKey]  = row.version,
        h[row.signedOffKey] = row.signedOffBy,
        // Per language, because each is checked independently upstream: the
        // English of a narration can be human-verified while its Urdu is only
        // machine-checked, and an answer quoting the Urdu must not inherit the
        // English's assurance.
        h['verification_' + row.matnKey] = row.verification

    MERGE (col:Collection { name: row.collection })
      SET col.rung = 'transmitted', col.tier = 'sovereign'
    MERGE (h)-[:IN_COLLECTION]->(col)

    FOREACH (_ IN CASE WHEN row.chapterKey IS NULL THEN [] ELSE [1] END |
      MERGE (ch:Chapter { chapterKey: row.chapterKey })
        SET ch.name       = row.chapterName,
            ch.nameArabic = row.chapterNameArabic,
            ch.number     = row.chapterNumber,
            ch.source     = row.chapterSource,
            ch.collection = row.collection,
            ch.rung       = 'transmitted',
            ch.tier       = 'sovereign'
      MERGE (ch)-[:IN_COLLECTION]->(col)
      MERGE (h)-[:IN_CHAPTER]->(ch)
    )

    FOREACH (n IN row.narrators |
      MERGE (nar:Narrator { narratorId: n.id })
        ON CREATE SET nar.name = n.name, nar.nameEnglish = n.nameEnglish
      MERGE (h)-[r:NARRATED_BY]->(nar)
        SET r.order = n.order
    )

    RETURN row.translationId AS translationId
    `,
    { rows, force: options.force === true },
  );

  return { applied: applied.length, stale: rows.length - applied.length };
}

/** Split a stream into fixed-size chunks for batching. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
