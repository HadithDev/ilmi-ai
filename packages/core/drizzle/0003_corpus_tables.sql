-- The corpus moves to Postgres.
--
-- Narrations lived in Neo4j, which was holding two unrelated jobs: the landing
-- zone for everything arriving from upstream, and the vector index. Neither is
-- what a graph database is for, and the vector half had a hard ceiling — a 1 GB
-- page cache against 0.85 GB of vectors for one collection.
--
-- This table is the SOURCE OF TRUTH. The vector index is derived from it and
-- disposable: the search index can be dropped and rebuilt from these rows
-- without re-ingesting from upstream, and without paying for enrichment again,
-- because the enrichment output is stored here too.

CREATE TABLE IF NOT EXISTS "hadiths" (
  "hadith_id"          text PRIMARY KEY,
  "reference"          text NOT NULL,
  "collection"         text NOT NULL,
  "chapter_name"       text,
  -- `collection::chapterName`. Scoped by collection because "The Book Of
  -- Fasting" exists in several and they are different kitabs.
  "chapter_key"        text,
  "chapter_number"     integer,
  -- ⚠️ Upstream's grade column DEFAULTS to 'sahih' and nothing writes it after
  -- import, so an ungraded narration is indistinguishable from a graded one.
  -- grade_assessed carries that fact so a citation can admit it.
  "grade"              varchar(32) NOT NULL,
  "grade_assessed"     boolean NOT NULL DEFAULT false,
  "rung"               varchar(24) NOT NULL DEFAULT 'transmitted',
  "tier"               varchar(16) NOT NULL DEFAULT 'sovereign',
  -- Enrichment state lives with the narration, not with the vectors. It is the
  -- only expensive step, so it must outlive whichever vector store is current.
  "enrichment_version" varchar(16),
  "enrichment_model"   text,
  "enriched_at"        timestamp with time zone,
  "enrichment_payload" jsonb,
  "created_at"         timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at"         timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "hadiths_collection_idx" ON "hadiths" ("collection");
-- Kitab-sibling traversal: what else the compiler grouped with this.
CREATE INDEX IF NOT EXISTS "hadiths_chapter_idx"    ON "hadiths" ("chapter_key");
-- The enrichment worker's selection predicate.
CREATE INDEX IF NOT EXISTS "hadiths_enrichment_idx" ON "hadiths" ("enrichment_version");

-- One row per narration per language, because ingestion is per TRANSLATION:
-- each language is reviewed independently upstream, so a narration fills in its
-- languages over months and a missing language is normal, not an error.
CREATE TABLE IF NOT EXISTS "hadith_translations" (
  "hadith_id"     text NOT NULL REFERENCES "hadiths" ("hadith_id") ON DELETE CASCADE,
  "language"      varchar(8) NOT NULL,
  "matn"          text NOT NULL,
  "isnad"         text,
  -- Upstream's row version. Ingest refuses an equal or lower version, which is
  -- what makes an at-least-once queue safe.
  "version"       integer NOT NULL DEFAULT 0,
  -- PER LANGUAGE. The English of a narration can be human-verified while its
  -- Urdu is only machine-checked; an answer quoting the Urdu must not inherit
  -- the English's assurance.
  "verification"  varchar(16),
  "signed_off_by" text,
  "updated_at"    timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("hadith_id", "language")
);

CREATE INDEX IF NOT EXISTS "hadith_translations_language_idx"
  ON "hadith_translations" ("language");

-- 2,875 narrators and 34,153 transmission links are already scraped and have
-- never been loaded anywhere. The one-hop use — what else this narrator
-- transmitted — is a join. Multi-hop chain analysis can wait for a recursive
-- CTE or a reintroduced graph.
CREATE TABLE IF NOT EXISTS "narrators" (
  "narrator_id"  text PRIMARY KEY,
  "name"         text,
  "name_english" text
);

CREATE TABLE IF NOT EXISTS "hadith_narrators" (
  "hadith_id"   text NOT NULL REFERENCES "hadiths" ("hadith_id") ON DELETE CASCADE,
  "narrator_id" text NOT NULL REFERENCES "narrators" ("narrator_id") ON DELETE CASCADE,
  -- Position in the chain. Order is the whole meaning of an isnad.
  "position"    integer NOT NULL,
  PRIMARY KEY ("hadith_id", "narrator_id", "position")
);

CREATE INDEX IF NOT EXISTS "hadith_narrators_narrator_idx"
  ON "hadith_narrators" ("narrator_id");
