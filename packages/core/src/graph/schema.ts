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

  // ── Scripture ──────────────────────────────────────────────────────────
  // Verses are keyed by `verseKey` ("4:34") rather than by an upstream row id:
  // the key is the same in every edition and every citation a reader has seen,
  // so it is the one identifier that survives a change of source.
  `CREATE CONSTRAINT verse_key IF NOT EXISTS
     FOR (v:Verse) REQUIRE v.verseKey IS UNIQUE`,
  `CREATE CONSTRAINT surah_number IF NOT EXISTS
     FOR (s:Surah) REQUIRE s.number IS UNIQUE`,
  `CREATE CONSTRAINT tafsir_section_id IF NOT EXISTS
     FOR (t:TafsirSection) REQUIRE t.sectionId IS UNIQUE`,
  `CREATE CONSTRAINT tafsir_edition_id IF NOT EXISTS
     FOR (e:TafsirEdition) REQUIRE e.editionId IS UNIQUE`,

  // ── Collection structure ───────────────────────────────────────────────
  // The kitab a narration sits in is the strongest complete topical signal the
  // corpus has (upstream's own topic tables hold 1 and 26 rows), so it gets
  // first-class nodes rather than a string property.
  `CREATE CONSTRAINT collection_name IF NOT EXISTS
     FOR (c:Collection) REQUIRE c.name IS UNIQUE`,
  `CREATE CONSTRAINT chapter_key IF NOT EXISTS
     FOR (ch:Chapter) REQUIRE ch.chapterKey IS UNIQUE`,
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

  // Every retrieval filters on both axes of the provenance model, so both are
  // indexed on every citable label. `tier` keeps fed data out of evidence;
  // `rung` keeps a commentator's opinion from being phrased as revelation.
  `CREATE INDEX hadith_tier IF NOT EXISTS FOR (h:Hadith) ON (h.tier)`,
  `CREATE INDEX verse_surah IF NOT EXISTS FOR (v:Verse) ON (v.surah)`,
  `CREATE INDEX tafsir_tier IF NOT EXISTS FOR (t:TafsirSection) ON (t.tier)`,
  `CREATE INDEX tafsir_language IF NOT EXISTS FOR (t:TafsirSection) ON (t.language)`,
  `CREATE INDEX chapter_name IF NOT EXISTS FOR (ch:Chapter) ON (ch.name)`,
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

  // Verses get their own index because the literal lookup people actually
  // perform here is a reference ("4:34", "Surah An-Nisa") or a remembered
  // phrase — neither of which a vector search handles well.
  `CREATE FULLTEXT INDEX verse_text IF NOT EXISTS
     FOR (v:Verse) ON EACH [v.textUthmani, v.textSimple, v.translationEn, v.translationUr, v.verseKey]`,

  // Tafsir is searched by phrase far more than hadith is: a researcher looking
  // for a commentator's treatment of a term wants the term, not its neighbourhood.
  `CREATE FULLTEXT INDEX tafsir_text IF NOT EXISTS
     FOR (t:TafsirSection) ON EACH [t.content, t.sectionTitle]`,

  // Kitab names are how a situational question finds its topic.
  `CREATE FULLTEXT INDEX chapter_text IF NOT EXISTS
     FOR (ch:Chapter) ON EACH [ch.name, ch.nameArabic]`,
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
