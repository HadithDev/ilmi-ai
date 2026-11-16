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
  // Without this the embedding writer's MERGE is a label scan — and it runs
  // ~30 times per narration, so at corpus scale that is the whole pass.
  `CREATE CONSTRAINT embedding_id IF NOT EXISTS
     FOR (e:Embedding) REQUIRE e.embeddingId IS UNIQUE`,

  // ── Scripture ──────────────────────────────────────────────────────────
  // Verses are keyed by 'verseKey' ("4:34") rather than by an upstream row id:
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
  // indexed on every citable label. 'tier' keeps fed data out of evidence;
  // 'rung' keeps a commentator's opinion from being phrased as revelation.
  `CREATE INDEX hadith_tier IF NOT EXISTS FOR (h:Hadith) ON (h.tier)`,
  `CREATE INDEX verse_surah IF NOT EXISTS FOR (v:Verse) ON (v.surah)`,
  `CREATE INDEX tafsir_tier IF NOT EXISTS FOR (t:TafsirSection) ON (t.tier)`,
  `CREATE INDEX tafsir_language IF NOT EXISTS FOR (t:TafsirSection) ON (t.language)`,
  `CREATE INDEX chapter_name IF NOT EXISTS FOR (ch:Chapter) ON (ch.name)`,
  // Retrieval queries one kind at a time and weights them differently, so the
  // kind is a filter on every vector search.
  `CREATE INDEX embedding_kind IF NOT EXISTS FOR (e:Embedding) ON (e.kind)`,
  `CREATE INDEX embedding_language IF NOT EXISTS FOR (e:Embedding) ON (e.language)`,
];

/**
 * Full-text index over hadith text.
 *
 * The keyword half of hybrid search. Vectors are poor at exactly the things
 * this is good at: a literal reference like "Sahih Bukhari 6708", a narrator's
 * name, a rare term. Both halves are needed; neither is sufficient.
 */
export const FULLTEXT_INDEXES = [
  // ⚠️ These property names MUST match what 'upsert.ts' actually writes.
  //
  // They did not. This index was declared over 'matnAr'/'matnUr'/'matnEn'
  // while ingestion writes 'matn_ar'/'matn_ur'/'matn_en', so it indexed only
  // 'reference' — and a full-text index over absent properties does not error,
  // it returns nothing. Searching "prayer" gave 0 hits against 1,786
  // narrations that contain the word. Combined with there being no Embedding
  // nodes yet, hadith were unreachable by BOTH halves of hybrid search while
  // every index reported ONLINE and healthy.
  //
  // The per-language property keys are built by 'matnKey()' in upsert.ts.
  // If you change one, change the other in the same commit.
  `CREATE FULLTEXT INDEX hadith_text IF NOT EXISTS
     FOR (h:Hadith) ON EACH [h.matn_ar, h.matn_ur, h.matn_en, h.reference]`,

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
 * Vector indexes — one per embedding kind, each on its own label.
 *
 * ┌─ Why the label and not just the index name ────────────────────────────┐
 * │ This was declared four times as `FOR (e:Embedding) ON (e.vector)` with │
 * │ four different names, which does not work: Neo4j permits ONE index per │
 * │ label-and-property pair. The first was created and the other three     │
 * │ were SILENTLY SKIPPED — no error, because `IF NOT EXISTS` found an     │
 * │ equivalent index. Verified: only `embedding_matn` existed, so three of │
 * │ the four kinds had no index at all and a query against them would      │
 * │ simply have returned nothing.                                         │
 * │                                                                       │
 * │ So each kind carries its own label alongside `:Embedding`. The shared  │
 * │ label keeps counting and deletion generic; the specific one makes the  │
 * │ per-kind index possible and the per-kind query exact.                  │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Separate indexes rather than one shared index because the kinds mean
 * different things and are searched with different weights: a hit on a
 * generated question is strong evidence of intent, a hit on a summary is
 * weaker. One index would return a single top-k across all kinds and the
 * minority kinds would lose recall to the majority — filtering after the fact
 * cannot recover what top-k already discarded.
 */
const VECTOR_KINDS = ["matn", "question", "scenario", "summary"] as const;

/** The per-kind label. Closed set, so interpolating it into Cypher is safe. */
export const EMBEDDING_LABELS = {
  matn: "MatnEmbedding",
  question: "QuestionEmbedding",
  scenario: "ScenarioEmbedding",
  summary: "SummaryEmbedding",
} as const satisfies Record<(typeof VECTOR_KINDS)[number], string>;

export const VECTOR_INDEX_NAMES = {
  matn: "embedding_matn",
  question: "embedding_question",
  scenario: "embedding_scenario",
  summary: "embedding_summary",
} as const satisfies Record<(typeof VECTOR_KINDS)[number], string>;

function vectorIndexStatements(): string[] {
  return VECTOR_KINDS.map(
    (kind) => `
      CREATE VECTOR INDEX ${VECTOR_INDEX_NAMES[kind]} IF NOT EXISTS
        FOR (e:${EMBEDDING_LABELS[kind]}) ON (e.vector)
        OPTIONS { indexConfig: {
          \`vector.dimensions\`: ${VECTOR_DIMENSIONS},
          \`vector.similarity_function\`: '${VECTOR_SIMILARITY}'
        }}`,
  );
}

/**
 * The original, wrong index: one on the shared `:Embedding` label.
 *
 * Dropped rather than left, because every node carries `:Embedding` so it
 * would index all four kinds into one space and quietly compete with the
 * per-kind indexes. Safe to drop only because no vectors exist yet — once
 * they do, dropping a vector index means re-embedding, which is why
 * `repairDriftedFullText` deliberately does not touch vector indexes.
 */
const RETIRED_INDEXES = ["DROP INDEX embedding_matn_legacy IF EXISTS"];

/**
 * Apply the schema. Idempotent — safe to run on every boot.
 *
 * Runs statements sequentially rather than in parallel: Neo4j serialises
 * schema changes anyway, and concurrent DDL produces confusing lock errors
 * rather than useful speed.
 */
export async function applySchema(graph: GraphClient): Promise<void> {
  await repairDriftedFullText(graph);

  const statements = [
    ...RETIRED_INDEXES,
    ...CONSTRAINTS,
    ...INDEXES,
    ...FULLTEXT_INDEXES,
    ...vectorIndexStatements(),
  ];
  for (const statement of statements) {
    await graph.write(statement);
  }
}

/**
 * Drop any full-text index whose indexed properties no longer match the
 * declaration above, so the next CREATE rebuilds it correctly.
 *
 * `IF NOT EXISTS` makes a statement idempotent, which is what you want for a
 * schema applied on every boot — and it also means such a statement can never
 * *correct* an index that already exists with the wrong definition. That is
 * how `hadith_text` stayed indexed over property names nothing writes:
 * applySchema ran cleanly on every boot and skipped it every time, because an
 * index by that name existed.
 *
 * Silent is the problem. A full-text index over absent properties reports
 * ONLINE at 100% and simply returns no rows, so the failure looks like a
 * corpus with nothing in it rather than like a broken index.
 *
 * Only full-text indexes are repaired here. Dropping and rebuilding one is
 * cheap and the graph is derived anyway; constraints and vector indexes are
 * left alone because rebuilding a vector index means re-embedding, which is a
 * deliberate operation and not something a boot should decide to do.
 */
async function repairDriftedFullText(graph: GraphClient): Promise<void> {
  const declared = new Map<string, Set<string>>();
  for (const statement of FULLTEXT_INDEXES) {
    const name = /FULLTEXT INDEX (\w+)/.exec(statement)?.[1];
    const body = /ON EACH \[([^\]]+)\]/.exec(statement)?.[1];
    if (!name || !body) continue;
    declared.set(
      name,
      new Set(body.split(",").map((part) => part.trim().split(".").slice(1).join("."))),
    );
  }

  const existing = await graph.read<{ name: string; properties: string[] }>(
    `SHOW INDEXES YIELD name, type, properties
       WHERE type = 'FULLTEXT'
       RETURN name, properties`,
  );

  for (const index of existing) {
    const want = declared.get(index.name);
    if (!want) continue;
    const have = new Set(index.properties ?? []);
    const matches = have.size === want.size && [...want].every((p) => have.has(p));
    if (matches) continue;

    // Index names come from FULLTEXT above, never from user input, so the
    // interpolation is safe — and DROP INDEX cannot be parameterised.
    await graph.write(`DROP INDEX ${index.name} IF EXISTS`);
  }
}
