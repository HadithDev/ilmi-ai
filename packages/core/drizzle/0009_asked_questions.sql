-- The question bank: what Muslims ask on other platforms, grouped into
-- clusters of the same question and ranked by how often it is asked. See
-- adr-021 and domain/question-bank.
--
-- These are other people's questions, never sources: nothing in retrieval
-- reads these tables, and no answer may cite them. Everything here is rebuilt
-- by re-running the harvest, so the tables are as disposable as the rest of
-- this database. All three are new; nothing existing is touched.

-- Rebuilt from scratch on every harvest, so ids are not stable: nothing may
-- point at a cluster from outside these tables.
CREATE TABLE IF NOT EXISTS "asked_question_clusters" (
  "id" serial PRIMARY KEY,
  "rank" integer NOT NULL,
  "canonical" text NOT NULL,
  "languages" text[] NOT NULL,
  "topics" text[] DEFAULT '{}' NOT NULL,
  "size" integer NOT NULL,
  "sources" integer NOT NULL,
  "popularity" real NOT NULL,
  "first_asked" timestamp with time zone,
  "last_asked" timestamp with time zone
);
CREATE INDEX IF NOT EXISTS "asked_question_clusters_rank_idx" ON "asked_question_clusters" ("rank");

-- One row per question as it appeared at its source. (source, source_id) is
-- its identity, so a harvest is an upsert. No author is stored.
CREATE TABLE IF NOT EXISTS "asked_questions" (
  "id" serial PRIMARY KEY,
  "source" text NOT NULL,
  "source_id" text NOT NULL,
  "url" text,
  "question" text NOT NULL,
  "language" varchar(8) NOT NULL,
  "topics" text[] DEFAULT '{}' NOT NULL,
  "asked_at" timestamp with time zone,
  "score" integer,
  "answers" integer,
  "views" integer,
  "engagement" real DEFAULT 0 NOT NULL,
  "cluster_id" integer REFERENCES "asked_question_clusters"("id") ON DELETE SET NULL,
  "similarity" real,
  "collected_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "asked_questions_source_idx" ON "asked_questions" ("source", "source_id");
CREATE INDEX IF NOT EXISTS "asked_questions_cluster_idx" ON "asked_questions" ("cluster_id");

CREATE TABLE IF NOT EXISTS "question_harvests" (
  "id" serial PRIMARY KEY,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone,
  "report" jsonb,
  "error" text
);
