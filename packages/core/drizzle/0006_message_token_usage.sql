-- What each answer cost, in tokens the provider reported.
--
-- Nullable on purpose: null is "not recorded", which is what every existing
-- row is and what a provider that reports no usage leaves behind. The daily
-- allowance reads null as nothing spent — erring toward letting someone ask
-- rather than refusing them over a figure we never had.
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "input_tokens" integer;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "output_tokens" integer;
