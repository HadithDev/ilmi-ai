-- How long a channel's answers should be in this conversation: "concise" or
-- "detailed". Set by Telegram's /concise and /detailed so the choice sticks
-- to the conversation the way /lang does.
--
-- Nullable with no default: a metadata-only change, and null means "use the
-- request's default", which is concise.
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "depth" varchar(16);
