-- The tafsir corpus, owned here (adr-024, adr-026). First source: QUL's 108
-- tafsir exports. See .claude/kb/domain/tafsir.md.
--
-- Three new tables and one view. Nothing existing is touched, and nothing in
-- this file drops, alters or rewrites a table that already holds data.
--
-- APPEND-ONLY BY DESIGN. An import never deletes or updates a section. A new
-- version of an edition's source file becomes a new tafsir_imports row with its
-- own sections, and the edition's current_import_id moves to it; the old rows
-- stay. Rebuild-by-replay therefore never needs the old data back, and a bad
-- import is undone by pointing current_import_id at the previous one.

CREATE TABLE IF NOT EXISTS "tafsir_editions" (
  -- `<source>:<source id>`, e.g. `qul:22`. Stable across re-imports.
  "edition_id"        text PRIMARY KEY,
  "source"            text NOT NULL,
  "source_ref"        text NOT NULL,
  "slug"              text NOT NULL,
  "name"              text NOT NULL,
  -- The mufassir. QUL's data does not carry it, so it starts NULL and must be
  -- filled before an edition is cited: an unattributed interpretation reads as
  -- "Islam says" (CLAUDE.md rule 4).
  "author"            text,
  -- ISO 639-1, from an explicit table in tafsir/sources.ts. Never guessed.
  "language"          varchar(8) NOT NULL,
  "language_name"     text NOT NULL,
  "rung"              varchar(24) NOT NULL DEFAULT 'interpretation',
  -- Nobody reviews tafsir (adr-024). `imported` says so on every row.
  "review_state"      varchar(16) NOT NULL DEFAULT 'imported',
  -- `unconfirmed` | `cleared` | `refused`. QUL confirms no tafsir licence; an
  -- edition that is not `cleared` must not reach a user.
  "licence_state"     varchar(16) NOT NULL DEFAULT 'unconfirmed',
  "current_import_id" integer,
  "created_at"        timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at"        timestamp with time zone DEFAULT now() NOT NULL
);

-- The import log. One row per attempt at one edition's source file, kept
-- forever, including failures: this is the record of what was imported.
CREATE TABLE IF NOT EXISTS "tafsir_imports" (
  "id"                serial PRIMARY KEY,
  "edition_id"        text NOT NULL REFERENCES "tafsir_editions" ("edition_id"),
  "source_url"        text NOT NULL,
  "source_file"       text NOT NULL,
  "source_md5"        varchar(32) NOT NULL,
  "source_bytes"      integer NOT NULL,
  "source_updated_on" text,
  -- `running` | `complete` | `failed` | `empty` (file verified, carries no
  -- text; never becomes current).
  "status"            varchar(16) NOT NULL,
  -- Rows in the file, ayahs among them, rows dropped as exact duplicates.
  "rows_in_file"      integer,
  "distinct_ayahs"    integer,
  "duplicate_rows"    integer,
  -- Ayahs with commentary of their own, and ayahs with none and no group.
  "sections"          integer,
  "uncovered_ayahs"   integer,
  "html_chars"        bigint,
  "plain_chars"       bigint,
  -- md5 of every section's text_html joined in reading order. Computed from
  -- the file before writing and from the database after; the import only
  -- completes when the two agree. That is the "nothing was lost" check.
  "content_md5"       varchar(32),
  "anomalies"         jsonb,
  "error"             text,
  "started_at"        timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at"       timestamp with time zone
);
CREATE INDEX IF NOT EXISTS "tafsir_imports_edition_idx" ON "tafsir_imports" ("edition_id");

DO $$ BEGIN
  ALTER TABLE "tafsir_editions"
    ADD CONSTRAINT "tafsir_editions_current_import_fk"
    FOREIGN KEY ("current_import_id") REFERENCES "tafsir_imports" ("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- One row per passage of commentary. A passage often explains several ayahs
-- at once; `ayah_keys` lists them, and the passage is stored once, under the
-- first (`ayah_key`, QUL's group_ayah_key).
CREATE TABLE IF NOT EXISTS "tafsir_sections" (
  "id"          bigserial PRIMARY KEY,
  "import_id"   integer NOT NULL REFERENCES "tafsir_imports" ("id"),
  "edition_id"  text NOT NULL REFERENCES "tafsir_editions" ("edition_id"),
  "ayah_key"    text NOT NULL,
  "from_surah"  smallint NOT NULL,
  "from_ayah"   smallint NOT NULL,
  "to_surah"    smallint NOT NULL,
  "to_ayah"     smallint NOT NULL,
  "ayah_keys"   text[] NOT NULL,
  -- Exactly as the source shipped it. Never edited (adr-024: import, not
  -- authorship).
  "text_html"   text NOT NULL,
  -- Derived from text_html for models and search: tags removed, entities
  -- decoded, block boundaries kept as blank lines.
  "text_plain"  text NOT NULL,
  "created_at"  timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "tafsir_sections_import_ayah_idx" ON "tafsir_sections" ("import_id", "ayah_key");
-- "What does this edition say about 2:255?" is `ayah_keys @> '{2:255}'`.
CREATE INDEX IF NOT EXISTS "tafsir_sections_ayah_keys_idx" ON "tafsir_sections" USING gin ("ayah_keys");
CREATE INDEX IF NOT EXISTS "tafsir_sections_edition_idx" ON "tafsir_sections" ("edition_id", "from_surah", "from_ayah");

-- The sections every reader should use: each edition's current import only.
CREATE OR REPLACE VIEW "tafsir_current_sections" AS
  SELECT s.*, e.name AS edition_name, e.author, e.language, e.licence_state, e.review_state, e.rung
  FROM "tafsir_sections" s
  JOIN "tafsir_editions" e ON e.edition_id = s.edition_id AND e.current_import_id = s.import_id;
