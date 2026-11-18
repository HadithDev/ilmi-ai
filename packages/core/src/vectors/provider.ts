/**
 * Building the vector store.
 *
 * One implementation, behind a port that briefly had three. That is not waste:
 * the port is what made replacing Neo4j with pgvector, and pgvector with
 * Qdrant, a config change and a re-embed rather than a rewrite — twice, in two
 * days. It stays because the store will change again when books arrive at a
 * scale where object-storage-backed indexes earn their keep.
 *
 * Both predecessors are gone rather than kept as options. A second store that
 * nothing writes to is not a fallback; it is an empty database that answers
 * every question with silence while reporting perfect health.
 */

import { createQdrantVectorStore, type QdrantConfig } from "./qdrant.ts";
import type { VectorStore } from "./types.ts";

export interface VectorStoreConfig extends QdrantConfig {}

export function createVectorStore(config: VectorStoreConfig): VectorStore {
  return createQdrantVectorStore(config);
}

/**
 * The store with its schema-creation hook exposed.
 *
 * Only the enrichment worker needs it — creating collections is a write-path
 * concern, and the server should never be the thing that brings a store into
 * existence.
 */
export function createVectorStoreWithSchema(
  config: VectorStoreConfig,
): VectorStore & { ensureSchema(): Promise<void> } {
  return createQdrantVectorStore(config) as VectorStore & { ensureSchema(): Promise<void> };
}
