/**
 * Writing vectors into the graph.
 *
 * `(:Hadith)-[:HAS_EMBEDDING]->(:Embedding { kind, language, vector, text })`
 *
 * A node rather than a property on the Hadith, for two reasons that both bite:
 * a narration has around thirty of them, and Neo4j's vector indexes cover one
 * property per index — so thirty properties would mean thirty indexes.
 *
 * `text` is stored alongside the vector deliberately. It makes an index
 * rebuildable without re-running enrichment, which is the difference between
 * a model change costing an embedding bill and costing the whole enrichment
 * bill again.
 */

import type { EmbeddingUnit } from "@ilmi/contracts";
import type { GraphClient } from "./driver.ts";
import { EMBEDDING_LABELS, VECTOR_DIMENSIONS } from "./schema.ts";

/** One unit with its vector, ready to write. */
export interface EmbeddedUnit extends EmbeddingUnit {
  vector: number[];
  /** The model that produced it. Recorded so a mixed index is detectable. */
  model: string;
  /** The enrichment version the source text came from. */
  enrichmentVersion: string;
}

export interface EmbeddingWriteResult {
  written: number;
  /** Units skipped because their narration is not in the graph. */
  held: number;
}

/**
 * How many vectors go in one transaction.
 *
 * Smaller than the hadith batch of 500: each row carries a 1024-float array,
 * so 200 is already a few megabytes of parameters. Large enough to amortise
 * the round trip, small enough that a rollback is cheap.
 */
export const EMBEDDING_BATCH_SIZE = 200;

/**
 * Write a batch of vectors.
 *
 * Idempotent on `(hadithId, kind, language, text)` — the same text embedded
 * twice updates one node rather than creating a second. Keying on the text and
 * not just the kind matters: a narration has 4-7 `question` vectors and they
 * are distinguished by nothing else.
 *
 * `MATCH` on the Hadith rather than `MERGE`: a vector whose narration is not
 * in the graph is held, not written against a stub. An `Embedding` hanging off
 * a node with no matn would be retrievable and unciteable.
 */
export async function writeEmbeddings(
  graph: GraphClient,
  units: readonly EmbeddedUnit[],
): Promise<EmbeddingWriteResult> {
  if (units.length === 0) return { written: 0, held: 0 };

  // Refuse a wrong-width vector before it reaches the database. Neo4j would
  // accept the write and reject it at index time instead, far from the cause.
  const wrong = units.find((u) => u.vector.length !== VECTOR_DIMENSIONS);
  if (wrong) {
    throw new Error(
      `embedding for ${wrong.hadithId}/${wrong.kind}/${wrong.language} has ` +
        `${wrong.vector.length} dimensions, expected ${VECTOR_DIMENSIONS}. ` +
        "Vectors of different widths in one index make cosine distance meaningless.",
    );
  }

  // Grouped by kind, because each kind carries its own label and Cypher
  // cannot parameterise a label in MERGE. Four groups at most, and the label
  // comes from a closed record rather than from input, so interpolating it is
  // safe.
  const byKind = new Map<EmbeddedUnit["kind"], EmbeddedUnit[]>();
  for (const unit of units) {
    const group = byKind.get(unit.kind);
    if (group) group.push(unit);
    else byKind.set(unit.kind, [unit]);
  }

  let written = 0;
  for (const [kind, group] of byKind) {
    const label = EMBEDDING_LABELS[kind];

    for (let i = 0; i < group.length; i += EMBEDDING_BATCH_SIZE) {
      const rows = group.slice(i, i + EMBEDDING_BATCH_SIZE).map((u) => ({
        hadithId: u.hadithId,
        language: u.language,
        text: u.text,
        vector: u.vector,
        model: u.model,
        enrichmentVersion: u.enrichmentVersion,
        // Deterministic, so the same text re-embedded updates in place rather
        // than adding a second node. Keyed on the text and not just the kind
        // because a narration has several 'question' vectors distinguished by
        // nothing else. Hashed to keep an indexed key bounded.
        embeddingId: `${u.hadithId}:${kind}:${u.language}:${fnv1a(u.text)}`,
      }));

      const applied = await graph.write<{ id: string }>(
        `
        UNWIND $rows AS row
        MATCH (h:Hadith { hadithId: row.hadithId })

        MERGE (e:Embedding { embeddingId: row.embeddingId })
          ON CREATE SET e.createdAt = datetime()
        SET e:${label},
            e.kind              = $kind,
            e.language          = row.language,
            e.text              = row.text,
            e.vector            = row.vector,
            e.model             = row.model,
            e.enrichmentVersion = row.enrichmentVersion,
            e.updatedAt         = datetime()

        MERGE (h)-[:HAS_EMBEDDING]->(e)
        RETURN row.embeddingId AS id
        `,
        { rows, kind },
      );
      written += applied.length;
    }
  }

  return { written, held: units.length - written };
}

/**
 * Remove every vector for a narration.
 *
 * Used when enrichment is re-derived at a new version: the old vectors are
 * deleted rather than left beside the new ones, because a stale generated
 * question is still a perfectly good match and would keep being returned.
 */
export async function clearEmbeddings(
  graph: GraphClient,
  hadithId: string,
): Promise<number> {
  const removed = await graph.write<{ n: number }>(
    `
    MATCH (:Hadith { hadithId: $hadithId })-[:HAS_EMBEDDING]->(e:Embedding)
    WITH collect(e) AS stale
    FOREACH (e IN stale | DETACH DELETE e)
    RETURN size(stale) AS n
    `,
    { hadithId },
  );
  return removed[0]?.n ?? 0;
}

/** Which narrations still need enriching at this version. */
export async function hadithNeedingEnrichment(
  graph: GraphClient,
  options: { collection?: string; chapterMatch?: string; version: string; limit: number },
): Promise<{ hadithId: string; reference: string; collection: string; chapterName: string | null; matn: Record<string, string> }[]> {
  return graph.read(
    `
    MATCH (h:Hadith)
    WHERE ($collection IS NULL OR h.collection = $collection)
      // Scoping by kitab, so a run can cover one topic rather than whichever
      // narrations happen to sort first. Case-insensitive substring: the
      // operator knows "Fasting", not "Kitab Ul Siyam".
      AND ($chapterMatch IS NULL OR toLower(coalesce(h.chapterName, '')) CONTAINS toLower($chapterMatch))
      // Something readable to enrich. A node whose languages have not arrived
      // yet is skipped rather than enriched empty.
      AND (h.matn_ar IS NOT NULL OR h.matn_en IS NOT NULL OR h.matn_ur IS NOT NULL)
      // Not already done at this version. A version bump re-selects everything,
      // which is the intended way to re-derive after a prompt change.
      AND coalesce(h.enrichmentVersion, '') <> $version
    RETURN h.hadithId   AS hadithId,
           h.reference   AS reference,
           h.collection  AS collection,
           h.chapterName AS chapterName,
           { ar: h.matn_ar, en: h.matn_en, ur: h.matn_ur } AS matn
    ORDER BY h.hadithId
    // 'toInteger' because the driver marshals a JS number as a float, and
    // Neo4j's LIMIT rejects '1.0' — "not a valid value. Must be a
    // non-negative integer." The error names LIMIT, which is helpful, but the
    // cause is the parameter type rather than the clause.
    LIMIT toInteger($limit)
    `,
    {
      collection: options.collection ?? null,
      chapterMatch: options.chapterMatch ?? null,
      version: options.version,
      limit: options.limit,
    },
  );
}

/**
 * Mark a narration enriched, and store the raw payload.
 *
 * The payload is retained because the corpus is re-derived rather than
 * patched: an improved prompt means replaying from what the model said, and
 * without the payload that means paying for every call again.
 */
export async function recordEnrichment(
  graph: GraphClient,
  hadithId: string,
  stored: { enrichmentVersion: string; model: string; producedAt: string; output: unknown },
): Promise<void> {
  await graph.write(
    `
    MATCH (h:Hadith { hadithId: $hadithId })
    SET h.enrichmentVersion = $version,
        h.enrichmentModel   = $model,
        h.enrichedAt        = datetime($producedAt),
        // Stored as a string: Neo4j cannot hold a nested map as a property,
        // and the shape is validated by zod on the way in and out anyway.
        h.enrichmentPayload = $payload
    `,
    {
      hadithId,
      version: stored.enrichmentVersion,
      model: stored.model,
      producedAt: stored.producedAt,
      payload: JSON.stringify(stored.output),
    },
  );
}

/**
 * 32-bit FNV-1a, hex.
 *
 * Only needs to distinguish one generated question from another on the same
 * narration — not to resist collision attacks. A cryptographic hash would be
 * 64 characters of key for no benefit.
 */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
