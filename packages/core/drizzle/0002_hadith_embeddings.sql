-- Hadith vectors in Postgres.
--
-- The extension itself is NOT created here. `CREATE EXTENSION vector` requires
-- rds_superuser and the `ilmi` role deliberately does not have it, so it is an
-- operator step run once:
--
--     CREATE EXTENSION IF NOT EXISTS vector;
--
-- This migration therefore fails loudly on a database where that has not
-- happened, which is the correct failure. A migration that silently created a
-- table with no vector column would leave a corpus indexed by nothing, and
-- nothing would report it until a search returned empty.

CREATE TABLE IF NOT EXISTS "hadith_embeddings" (
  "embedding_id"       text PRIMARY KEY,
  "hadith_id"          text NOT NULL,
  "kind"               varchar(16) NOT NULL,
  "language"           varchar(8) NOT NULL,
  "text"               text NOT NULL,
  "vector"             vector(1024) NOT NULL,
  "model"              text NOT NULL,
  "enrichment_version" varchar(16) NOT NULL,
  "updated_at"         timestamp with time zone DEFAULT now() NOT NULL
);

-- Clearing a narration's vectors before re-deriving them is the hot path for
-- re-enrichment, and it is a plain equality lookup.
CREATE INDEX IF NOT EXISTS "hadith_embeddings_hadith_idx"
  ON "hadith_embeddings" ("hadith_id");

-- ── One HNSW index per kind, PARTIAL ────────────────────────────────────────
-- Not one index over the whole table. pgvector applies a WHERE clause AFTER
-- the index scan by default, so a filtered search over a shared index returns
-- fewer than k rows — sometimes none — without erroring. A partial index per
-- kind removes the filter from the query path entirely.
--
-- This also mirrors the shape the graph store had to adopt after all four of
-- its vector indexes were declared over one label and property: Neo4j kept the
-- first and skipped the other three WITHOUT ERROR, reporting ONLINE at 100%
-- while three of four kinds had no index at all.
--
-- vector_cosine_ops because the embedding model is trained for cosine
-- similarity. Using L2 here would not error; it would quietly rank differently
-- from every similarity figure recorded during development.
CREATE INDEX IF NOT EXISTS "hadith_embeddings_hnsw_matn"
  ON "hadith_embeddings" USING hnsw ("vector" vector_cosine_ops)
  WHERE "kind" = 'matn';

CREATE INDEX IF NOT EXISTS "hadith_embeddings_hnsw_question"
  ON "hadith_embeddings" USING hnsw ("vector" vector_cosine_ops)
  WHERE "kind" = 'question';

CREATE INDEX IF NOT EXISTS "hadith_embeddings_hnsw_scenario"
  ON "hadith_embeddings" USING hnsw ("vector" vector_cosine_ops)
  WHERE "kind" = 'scenario';

CREATE INDEX IF NOT EXISTS "hadith_embeddings_hnsw_summary"
  ON "hadith_embeddings" USING hnsw ("vector" vector_cosine_ops)
  WHERE "kind" = 'summary';
