/**
 * The graph, in retirement.
 *
 * Narrations moved to Postgres (`core/corpus`) and vectors to Qdrant
 * (`core/vectors`). What remains here is the driver and the schema, still
 * imported directly by the Neo4j vector adapter, and the scripture writer.
 *
 * `upsert.ts` and `embeddings.ts` are no longer exported from this barrel —
 * their names now belong to the corpus. The files are kept rather than
 * deleted because they are the only written record of how the graph was
 * built, and traversal may want a graph again.
 */
export * from "./driver.ts";
export * from "./schema.ts";
export * from "./scripture.ts";
export * from "./batch.ts";
