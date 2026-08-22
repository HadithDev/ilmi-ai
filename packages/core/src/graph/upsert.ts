/**
 * Idempotent graph writes — the ingestion path.
 *
 * Every function here can run twice on the same event and leave the graph
 * identical. That is not a nicety: the feed will redeliver after a retry, and
 * the whole corpus will be replayed whenever enrichment improves. Ingestion
 * that is not idempotent turns a replay into a duplication.
 *
 * Applied versions are tracked **on the node**, not in Postgres. If that
 * ledger lived in another database, rebuilding the graph would leave it
 * claiming every event had already been applied, and the rebuild would
 * silently produce an empty graph.
 */

import type { Language, RelationSignedOff, TranslationSignedOff } from "@ilmi/contracts";
import type { GraphClient } from "./driver.ts";

/**
 * Apply a signed-off translation.
 *
 * Creates the Hadith node on first sight and fills in one language. A hadith
 * whose languages arrive months apart is the normal case, not an edge case,
 * so this must never assume the node is new or that other languages exist.
 *
 * Returns false when the event was stale and nothing was written.
 */
export async function upsertTranslation(
  graph: GraphClient,
  event: TranslationSignedOff,
): Promise<boolean> {
  const { hadith, language, version } = event;

  // Version comparison happens inside the query rather than as a read-then-
  // write in application code: two workers processing redelivered events
  // concurrently would both pass a separate check and then both write.
  const rows = await graph.write<{ applied: boolean }>(
    `
    MERGE (h:Hadith { hadithId: $hadithId })
    ON CREATE SET h.createdAt = datetime()

    WITH h, coalesce(h[$versionKey], -1) AS appliedVersion
    // Equal versions are redeliveries, not updates — only a strictly greater
    // version is new information.
    WHERE $version > appliedVersion

    SET h.grade         = $grade,
        h.reference     = $reference,
        h.collection    = $collection,
        h.chapterName   = $chapterName,
        h.updatedAt     = datetime(),
        h[$matnKey]     = $text,
        h[$isnadKey]    = $isnadText,
        h[$versionKey]  = $version,
        h[$signedOffKey] = $signedOffBy

    RETURN true AS applied
    `,
    {
      hadithId: hadith.hadithId,
      grade: hadith.grade,
      reference: hadith.reference,
      collection: hadith.collection,
      chapterName: hadith.chapterName ?? null,
      text: event.text,
      isnadText: event.isnadText ?? null,
      signedOffBy: event.provenance.signedOffBy,
      version,
      // Per-language property keys. Flat properties rather than a separate
      // Translation node: a hadith has at most three, they are always read
      // together with the hadith, and a join per language would buy nothing.
      matnKey: matnKey(language),
      isnadKey: `isnad_${language}`,
      versionKey: versionKey(language),
      signedOffKey: `signedOffBy_${language}`,
    },
  );

  const applied = rows.length > 0;
  if (applied) await linkNarrators(graph, event);
  return applied;
}

/** Property holding the hadith text for a language. */
export const matnKey = (language: Language): string => `matn_${language}`;

/** Property holding the last applied upstream version for a language. */
export const versionKey = (language: Language): string => `version_${language}`;

/**
 * Attach the chain of narrators.
 *
 * `MERGE` on the relationship as well as the node, so replaying an event does
 * not accumulate parallel edges between the same pair.
 */
async function linkNarrators(graph: GraphClient, event: TranslationSignedOff): Promise<void> {
  if (event.hadith.narrators.length === 0) return;

  await graph.write(
    `
    MATCH (h:Hadith { hadithId: $hadithId })
    UNWIND $narrators AS narrator
      MERGE (n:Narrator { narratorId: narrator.id })
        ON CREATE SET n.name = narrator.name, n.nameEnglish = narrator.nameEnglish
      MERGE (h)-[r:NARRATED_BY]->(n)
        SET r.order = narrator.order
    `,
    { hadithId: event.hadith.hadithId, narrators: event.hadith.narrators },
  );
}

/**
 * Remove a translation from the answerable corpus.
 *
 * Deletes the language's text, its version marker and its embeddings. The node
 * survives if other languages remain; it is removed entirely when the last one
 * goes, because a Hadith with no readable text cannot appear in an answer and
 * would only pollute traversal.
 */
export async function retractTranslation(
  graph: GraphClient,
  hadithId: string,
  language: Language,
): Promise<void> {
  await graph.write(
    `
    MATCH (h:Hadith { hadithId: $hadithId })
    OPTIONAL MATCH (h)-[:HAS_EMBEDDING]->(e:Embedding { language: $language })
    DETACH DELETE e
    WITH DISTINCT h
    REMOVE h[$matnKey], h[$versionKey], h[$isnadKey], h[$signedOffKey]

    WITH h, [k IN ['matn_ar','matn_ur','matn_en'] WHERE h[k] IS NOT NULL] AS remaining
    // No readable text left in any language — the node can no longer support
    // a citation, so it goes rather than lingering as an unciteable hop.
    FOREACH (_ IN CASE WHEN size(remaining) = 0 THEN [1] ELSE [] END |
      DETACH DELETE h
    )
    `,
    {
      hadithId,
      language,
      matnKey: matnKey(language),
      versionKey: versionKey(language),
      isnadKey: `isnad_${language}`,
      signedOffKey: `signedOffBy_${language}`,
    },
  );
}

/**
 * Apply a scholar-signed juristic relationship.
 *
 * These are never derived here — abrogation and qualification are theological
 * judgments made upstream, and they arrive carrying the reviewer's identity.
 * The edge is written with `status: 'verified'` because an unverified one
 * would have no way to reach this function.
 */
export async function upsertRelation(
  graph: GraphClient,
  event: RelationSignedOff,
): Promise<void> {
  // The relationship type cannot be parameterised in Cypher, so it is
  // interpolated — and therefore must come from the contract's closed enum,
  // never from free text. `RelationSignedOff` validates it before we get here.
  const type = event.type;

  await graph.write(
    `
    MATCH (from:Hadith { hadithId: $from })
    MATCH (to:Hadith   { hadithId: $to })
    MERGE (from)-[r:${type} { relationId: $relationId }]->(to)
    SET r.status     = 'verified',
        r.evidence   = $evidence,
        r.reviewedBy = $reviewedBy,
        r.reviewedAt = datetime($reviewedAt)
    `,
    {
      from: event.from,
      to: event.to,
      relationId: event.relationId,
      evidence: event.evidence,
      reviewedBy: event.reviewedBy,
      reviewedAt: event.reviewedAt,
    },
  );
}

/** Remove a withdrawn or corrected relationship. */
export async function retractRelation(graph: GraphClient, relationId: string): Promise<void> {
  await graph.write(`MATCH ()-[r { relationId: $relationId }]->() DELETE r`, { relationId });
}
