-- Conversations owned by a channel that holds its own accounts.
--
-- Muslim Tube signs its users in; Ilmi never sees that account and must not
-- grow one. The channel sends an opaque, channel-namespaced subject
-- (`mt:<userId>`) and every lookup for that channel is scoped by it, exactly
-- as a web conversation is scoped by `user_id`.
--
-- Nullable with no default and no foreign key, so this is a metadata-only
-- ADD COLUMN: instant, and no lock worth worrying about. Existing rows stay
-- NULL, which is correct — they are web conversations and are found by
-- `user_id`.
--
-- The namespace prefix is not decoration. Two channels' id spaces can collide,
-- and a bare id would let one channel's user inherit another's history.

ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "external_subject" text;

-- Serves the two lookups a channel conversation ever gets: the history list
-- (subject, newest first) and the daily ceiling count (subject, since
-- midnight). Without it both degrade to a sequential scan as the table grows,
-- and the ceiling count runs on every question.
CREATE INDEX IF NOT EXISTS "conversations_subject_idx"
  ON "conversations" ("external_subject", "created_at");
