/**
 * Vectors in Neo4j — the store we have, behind the port.
 *
 * A thin adapter over `graph/embeddings.ts` and the per-kind vector indexes.
 * Written first and deliberately adds nothing: the point of the seam is that
 * introducing it changes no behaviour, so a regression here would be a
 * regression in the port rather than in the store.
 *
 * ⚠️ This store does not scale past one collection. Each vector is 1,024
 * floats and `ilmi-neo4j` runs with a 1 GB page cache against a 2 GB heap;
 * Sahih Bukhari alone is ~208,000 vectors before HNSW overhead. It is correct,
 * it is here, and it is not where the corpus ends up.
 */

import type { HadithId, Language, VectorKind } from "@ilmi/contracts";
import type { GraphClient } from "../graph/driver.ts";
import { VECTOR_INDEX_NAMES } from "../graph/schema.ts";
import { clearEmbeddings, writeEmbeddings } from "../graph/embeddings.ts";
import type { StoredVector, VectorMatch, VectorStore, VectorWriteResult } from "./types.ts";

export function createNeo4jVectorStore(graph: GraphClient): VectorStore {
  return {
    name: "neo4j",

    write(units: readonly StoredVector[]): Promise<VectorWriteResult> {
      // `StoredVector` is `EmbeddedUnit` with the fields named for the port
      // rather than for the graph. Structurally identical today; mapped
      // explicitly so the port can gain a field without silently widening
      // what the graph writer receives.
      return writeEmbeddings(
        graph,
        units.map((u) => ({
          hadithId: u.hadithId,
          kind: u.kind,
          language: u.language,
          text: u.text,
          vector: u.vector,
          model: u.model,
          enrichmentVersion: u.enrichmentVersion,
        })),
      );
    },

    async search(kind: VectorKind, vector: number[], k: number): Promise<VectorMatch[]> {
      const rows = await graph.read<{
        hadithId: HadithId;
        language: Language;
        similarity: number;
        text: string;
      }>(
        `
        CALL db.index.vector.queryNodes($index, toInteger($k), $vector)
          YIELD node, score
        MATCH (h:Hadith)-[:HAS_EMBEDDING]->(node)
        RETURN h.hadithId    AS hadithId,
               node.language AS language,
               score         AS similarity,
               node.text     AS text
        ORDER BY score DESC
        `,
        { index: VECTOR_INDEX_NAMES[kind], k, vector },
      );

      return rows.map((r) => ({ ...r, kind }));
    },

    clear(hadithId: HadithId): Promise<number> {
      return clearEmbeddings(graph, hadithId);
    },

    async count(): Promise<number> {
      const [row] = await graph.read<{ n: number }>(
        `MATCH (e:Embedding) RETURN count(e) AS n`,
      );
      return Number(row?.n ?? 0);
    },
  };
}
