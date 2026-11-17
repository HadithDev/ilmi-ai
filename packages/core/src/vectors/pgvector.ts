/**
 * Vectors in Postgres, via pgvector.
 *
 * Chosen over a dedicated vector service because the database already exists:
 * `hadith-prod-pg` runs Postgres 15.18 with pgvector 0.8.2 available. No new
 * vendor, no new credential, no second thing to keep alive — and the vectors
 * stay inside infrastructure we control, which for a system whose premise is
 * sovereignty is not a small consideration.
 *
 * It is not the end state. Past roughly ten million vectors a store built for
 * the job — Turbopuffer, Qdrant, Vespa — earns its keep. That is books, and
 * books are not this quarter. Until then this removes the actual constraint,
 * which is Neo4j's 1 GB page cache, at the cost of one migration.
 *
 * ── Why four partial indexes ───────────────────────────────────────────────
 * Each kind gets its own HNSW index over `WHERE kind = '…'`, rather than one
 * index over the table filtered at query time. Two reasons, one of them
 * learned the hard way:
 *
 *   1. pgvector applies a WHERE after the index scan by default, so a filtered
 *      search over a shared index silently returns fewer than `k` rows — or
 *      none. 0.8 added iterative scans to work around it; a partial index
 *      avoids needing the workaround at all.
 *   2. The graph store had exactly this bug in another form. All four vector
 *      indexes were declared over the same label and property, Neo4j kept the
 *      first and skipped the rest WITHOUT ERROR, and three of four kinds had
 *      no index while reporting ONLINE. Separate indexes per kind is the shape
 *      that made that impossible to repeat.
 */

import { eq, sql } from "drizzle-orm";
import type { HadithId, Language, VectorKind } from "@ilmi/contracts";
import type { Database } from "../db/client.ts";
import { hadithEmbeddings } from "../db/schema.ts";
import { fnv1a } from "../graph/embeddings.ts";
import { VECTOR_DIMENSIONS } from "../graph/schema.ts";
import type { StoredVector, VectorMatch, VectorStore, VectorWriteResult } from "./types.ts";

/**
 * Rows per statement.
 *
 * Each carries 1,024 floats, so 200 rows is already several megabytes of
 * parameters. Large enough to amortise the round trip, small enough that a
 * failure re-does little. Matches the graph writer's batch for the same reason.
 */
const BATCH = 200;

export function createPgVectorStore(db: Database): VectorStore {
  return {
    name: "pgvector",

    async write(units: readonly StoredVector[]): Promise<VectorWriteResult> {
      if (units.length === 0) return { written: 0, held: 0 };

      // Refused before the database sees it. Postgres would reject a wrong
      // width too, but at index time and with a message about a column rather
      // than about a narration.
      const wrong = units.find((u) => u.vector.length !== VECTOR_DIMENSIONS);
      if (wrong) {
        throw new Error(
          `embedding for ${wrong.hadithId}/${wrong.kind}/${wrong.language} has ` +
            `${wrong.vector.length} dimensions, expected ${VECTOR_DIMENSIONS}. ` +
            "Vectors of different widths in one index make cosine distance meaningless.",
        );
      }

      let written = 0;
      for (let i = 0; i < units.length; i += BATCH) {
        const rows = units.slice(i, i + BATCH).map((u) => ({
          embeddingId: `${u.hadithId}:${u.kind}:${u.language}:${fnv1a(u.text)}`,
          hadithId: u.hadithId as string,
          kind: u.kind,
          language: u.language,
          text: u.text,
          vector: u.vector,
          model: u.model,
          enrichmentVersion: u.enrichmentVersion,
        }));

        const applied = await db
          .insert(hadithEmbeddings)
          .values(rows)
          // Re-embedding the same text replaces it rather than duplicating.
          // The key is derived from the text, so a CHANGED text is a different
          // row — which is why re-deriving calls `clear` first.
          .onConflictDoUpdate({
            target: hadithEmbeddings.embeddingId,
            set: {
              vector: sql`excluded.vector`,
              model: sql`excluded.model`,
              enrichmentVersion: sql`excluded.enrichment_version`,
              updatedAt: sql`now()`,
            },
          })
          .returning({ id: hadithEmbeddings.embeddingId });

        written += applied.length;
      }

      // Nothing is held back: unlike the graph store, this table does not
      // require the narration to exist first. A vector for an id the graph has
      // not yet seen is harmless — the retriever drops ids it cannot hydrate.
      return { written, held: units.length - written };
    },

    async search(kind: VectorKind, vector: number[], k: number): Promise<VectorMatch[]> {
      // `<=>` is cosine DISTANCE in pgvector: 0 is identical, 2 is opposite.
      // Converted to similarity here so the port speaks one language and the
      // fusion code never has to know which store it came from.
      const rows = await db
        .select({
          hadithId: hadithEmbeddings.hadithId,
          language: hadithEmbeddings.language,
          text: hadithEmbeddings.text,
          similarity: sql<number>`1 - (${hadithEmbeddings.vector} <=> ${JSON.stringify(vector)}::vector)`,
        })
        .from(hadithEmbeddings)
        .where(eq(hadithEmbeddings.kind, kind))
        // Ordering by the distance expression is what lets the planner use the
        // HNSW index. Ordering by the similarity alias would not.
        .orderBy(sql`${hadithEmbeddings.vector} <=> ${JSON.stringify(vector)}::vector`)
        .limit(k);

      return rows.map((r) => ({
        hadithId: r.hadithId as HadithId,
        kind,
        language: r.language as Language,
        similarity: Number(r.similarity),
        text: r.text,
      }));
    },

    async clear(hadithId: HadithId): Promise<number> {
      const removed = await db
        .delete(hadithEmbeddings)
        .where(eq(hadithEmbeddings.hadithId, hadithId as string))
        .returning({ id: hadithEmbeddings.embeddingId });
      return removed.length;
    },

    async count(): Promise<number> {
      const [row] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(hadithEmbeddings);
      return Number(row?.n ?? 0);
    },
  };
}
