/**
 * Which store holds the vectors.
 *
 * One switch, read once at wiring time — the same shape as the LLM provider,
 * and for the same reason: the choice is operational, not architectural, and
 * no call site should be able to tell which was made.
 *
 * ⚠️ The two stores are NOT kept in sync. Switching means the new store is
 * empty until the corpus is re-embedded into it. That is cheap on purpose:
 * enrichment output is stored on the narration, so re-embedding costs about a
 * cent per million tokens and never a second model call. It is still a
 * deliberate operation, not a flag you flip and forget — a switch with no
 * re-embed behind it is a corpus that answers nothing, and the failure looks
 * exactly like an empty database.
 */

import type { Database } from "../db/client.ts";
import type { GraphClient } from "../graph/driver.ts";
import { createNeo4jVectorStore } from "./neo4j.ts";
import { createPgVectorStore } from "./pgvector.ts";
import type { VectorStore } from "./types.ts";

export type VectorStoreKind = "neo4j" | "pgvector";

export interface VectorStoreConfig {
  kind?: VectorStoreKind;
  graph: GraphClient;
  db: Database;
}

/**
 * Defaults to `pgvector`.
 *
 * Deliberately, because the graph store does not survive one collection:
 * every vector is 1,024 floats and `ilmi-neo4j` runs with a 1 GB page cache,
 * while Sahih Bukhari alone is ~208,000 vectors before HNSW overhead. Neo4j
 * remains selectable for local work against a graph with no Postgres beside
 * it, and as somewhere to fall back to if pgvector turns out to disappoint.
 */
export function createVectorStore(config: VectorStoreConfig): VectorStore {
  const kind = config.kind ?? "pgvector";
  return kind === "neo4j"
    ? createNeo4jVectorStore(config.graph)
    : createPgVectorStore(config.db);
}
