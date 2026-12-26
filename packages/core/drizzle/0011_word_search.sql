-- Word search over the narrations (adr-028).
--
-- Vectors exist only for enriched narrations: on 2026-12-12 that was 22,127 of
-- 33,334, with Abu Dawood and Tirmidhi almost entirely missing, and nothing
-- else could find the rest. An index over the text reaches every narration we
-- hold, and finds exact names and terms that an embedding blurs.
--
-- Additive only: two functions and one index. Building the index blocks writes
-- to hadith_translations while it runs (measured locally, see adr-028); reads
-- continue. Ingestion retries, so a blocked write is a delay and not a loss.

-- Fold spelling that differs without meaning anything, on both sides of the
-- match: Arabic vowel marks, tatweel and invisible controls; alef, ya, kaf and
-- ha variants (Urdu keyboards type different code points for the same letter);
-- and British/American "-our", because the English stemmer keeps "neighbour"
-- and "neighbor" apart.
CREATE OR REPLACE FUNCTION "ilmi_fold"(txt text, lang text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN lang = 'en'
    THEN pg_catalog.regexp_replace(pg_catalog.lower(txt), '([a-z]{3,})our', '\1or', 'g')
    ELSE pg_catalog.translate(
      pg_catalog.regexp_replace(txt, '[\u0610-\u061A\u064B-\u065F\u0670\u0640\u06D6-\u06ED\u200B-\u200F\u202A-\u202E\u2066-\u2069]', '', 'g'),
      'أإآٱىیئؤکةۃہھۂ',
      'ااااييي' || 'وكهههه' || 'ه')
  END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ilmi_tsv"(txt text, lang text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE lang
    WHEN 'en' THEN pg_catalog.to_tsvector('pg_catalog.english'::regconfig, public.ilmi_fold(txt, lang))
    WHEN 'ar' THEN pg_catalog.to_tsvector('pg_catalog.arabic'::regconfig, public.ilmi_fold(txt, lang))
    -- Postgres has no Urdu stemmer. `simple` matches whole words.
    ELSE pg_catalog.to_tsvector('pg_catalog.simple'::regconfig, public.ilmi_fold(txt, lang))
  END
$$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hadith_translations_words_idx"
  ON "hadith_translations" USING gin ("ilmi_tsv"("matn", "language"));
