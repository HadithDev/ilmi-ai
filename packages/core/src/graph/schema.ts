/**
 * Graph schema — constraints and indexes, as code.
 *
 * "Schemaless" is a claim about node properties, not about integrity. A
 * knowledge graph still needs uniqueness guarantees (so a replayed event
 * updates rather than duplicates) and indexes (so traversal is not a scan).
 *
 * Every statement here is idempotent, so applying them is safe on every boot
 * and forms the graph's equivalent of a migration.
 */

import type { GraphClient } from "./driver.ts";

/**
 * Vector dimensions.
 *
 * Deliberately a single constant: changing embedding model means re-deriving
 * every vector, and a mismatch between index and query dimension fails at
 * query time with an unhelpful error. Treat a change here as a full rebuild.
 */
export const VECTOR_DIMENSIONS = 1024;

/** Cosine is the right metric for normalised text embeddings. */
const VECTOR_SIMILARITY = "cosine";

/**
 * Uniqueness constraints.
 *
 * These are what make ingestion idempotent: an event replayed after a retry
 * merges onto the existing node instead of creating a second one.
 */
const CONSTRAINTS = [
  `CREATE CONSTRAINT hadith_id IF NOT EXISTS
     FOR (h:Hadith) REQUIRE h.hadithId IS UNIQUE`,
  `CREATE CONSTRAINT concept_id IF NOT EXISTS
     FOR (c:Concept) REQUIRE c.conceptId IS UNIQUE`,
  `CREATE CONSTRAINT topic_id IF NOT EXISTS
     FOR (t:Topic) REQUIRE t.topicId IS UNIQUE`,
  `CREATE CONSTRAINT scenario_id IF NOT EXISTS
     FOR (s:Scenario) REQUIRE s.scenarioId IS UNIQUE`,
  `CREATE CONSTRAINT narrator_id IF NOT EXISTS
     FOR (n:Narrator) REQUIRE n.narratorId IS UNIQUE`,
];

/**
 * Property indexes.
 *
 * `grade` is indexed because every single retrieval filters on it — it is the
 * authenticity gate, applied even though ingestion already enforced it.
 */
const INDEXES = [
  `CREATE INDEX hadith_grade IF NOT EXISTS
     FOR (h:Hadith) ON (h.grade)`,
  `CREATE INDEX hadith_collection IF NOT EXISTS
     FOR (h:Hadith) ON (h.collection)`,
  `CREATE INDEX hadith_reference IF NOT EXISTS
     FOR (h:Hadith) ON (h.reference)`,
];

/**
 * Full-text index over hadith text.
 *
 * The keyword half of hybrid search. Vectors are poor at exactly the things
 * this is good at: a literal reference like "Sahih Bukhari 6708", a narrator's
 * name, a rare term. Both halves are needed; neither is sufficient.
 */
const FULLTEXT = [
  `CREATE FULLTEXT INDEX hadith_text IF NOT EXISTS
     FOR (h:Hadith) ON EACH [h.matnAr, h.matnUr, h.matnEn, h.reference]`,
];

/**
 * Vector indexes — one per embedding kind.
 *
 * Separate indexes rather than one shared index because the kinds mean
 * different things and are searched with different weights: a hit on a
 * generated question is strong evidence of intent, a hit on a summary is
 * weaker. Keeping them apart lets retrieval weight them independently.
 */
const VECTOR_KINDS = ["matn", "question", "scenario", "summary"] as const;

function vectorIndexStatements(): string[] {
  return VECTOR_KINDS.map(
    (kind) => `
      CREATE VECTOR INDEX embedding_${kind} IF NOT EXISTS
        FOR (e:Embedding) ON (e.vector)
        OPTIONS { indexConfig: {
          \`vector.dimensions\`: ${VECTOR_DIMENSIONS},
          \`vector.similarity_function\`: '${VECTOR_SIMILARITY}'
        }}`,
  );
}

/**
 * Apply the schema. Idempotent — safe to run on every boot.
 *
 * Runs statements sequentially rather than in parallel: Neo4j serialises
 * schema changes anyway, and concurrent DDL produces confusing lock errors
 * rather than useful speed.
 */
export async function applySchema(graph: GraphClient): Promise<void> {
  const statements = [...CONSTRAINTS, ...INDEXES, ...FULLTEXT, ...vectorIndexStatements()];
  for (const statement of statements) {
    await graph.write(statement);
  }
}
