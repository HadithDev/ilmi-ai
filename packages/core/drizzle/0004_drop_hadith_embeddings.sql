-- pgvector is retired; Qdrant holds the vectors.
--
-- The table is DROPPED rather than left behind. An unused table full of
-- vectors is not a fallback: a store nothing writes to answers every question
-- with silence while reporting perfect health, which is this system's
-- documented failure class and the one it must not re-create on purpose.
--
-- Nothing is lost. Enrichment output lives on the narration in `hadiths`, so
-- rebuilding the vectors costs an embed — about a cent per million tokens —
-- and never a second model call.
--
-- The `vector` extension is left installed. It is harmless, it was an operator
-- step to create, and dropping it would be a second rds_superuser action for
-- no benefit.

DROP TABLE IF EXISTS "hadith_embeddings";
