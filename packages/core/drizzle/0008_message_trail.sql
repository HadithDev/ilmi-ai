-- The work trail behind each answer: the steps the agent took (routing,
-- searches, judging, writing, checks) with their real outcomes, as streamed
-- to the reader. See adr-020.
--
-- Nullable with no default: a metadata-only change on a live table, and null
-- means "answered before the trail was recorded".
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "trail" jsonb;
