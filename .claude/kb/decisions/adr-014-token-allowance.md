---
title: "ADR-014: The daily allowance is counted in tokens, from the messages table"
updated: 2026-12-17
status: accepted
---

# ADR-014 — A daily allowance in tokens

## Context

Answering costs money per question, and the cost varies by more than an order of magnitude between
"is coffee halal" and a three-paragraph situation answered in `context` mode over six retrieved
narrations. Something has to cap what one person can spend in a day.

Three units were available:

| Unit | Honest? | Cheap? |
|---|---|---|
| Questions | No — charges a one-liner and a long situation the same | Yes |
| Characters | No — differs per script, and this system answers in Arabic and Urdu | Yes |
| Tokens | Yes — it is what the provider bills | Needs usage plumbed through the model port |

And three places to keep the count: in the channel (Muslim Tube), in Ilmi's memory, or in Ilmi's
database.

The first version of the Muslim Tube module counted questions in an in-process `Map`. It was
written that way because that service has no Redis client, and it has three faults: it resets on
every deploy, it does not hold across tasks, and it counts a unit that is not the cost. The last is
the one that matters — a user told "20 questions a day" who asks twenty long ones costs several
times a user who asks twenty short ones, and neither can see why.

## Decision

**Tokens, reported by the provider, never estimated.** `LlmRequest.onUsage` is an optional callback
the adapters fire once per request. Both adapters report it: the Anthropic one collects input from
`message_start` and output from `message_delta`; the OpenRouter one sets `stream_options.include_usage`,
without which a streamed answer reports nothing at all — and a streamed answer is every answer
anyone reads.

**Summed across every model call an answer makes**, via `createUsageMeter`. Judging sufficiency is a
model call too; counting only generation would undercount every question.

**The ledger is the `messages` table.** `input_tokens` and `output_tokens` on the assistant row;
the allowance is a `SUM` over the owner's messages since UTC midnight. Not a counter table, not a
cache.

**Checked before answering, charged after.** The cost of a question is not known until it has been
answered.

**Ilmi owns the limit, not the channel.** `MUSLIMTUBE_DAILY_TOKENS`, default 100,000 (opened at
60,000; raised to 400,000 on 2026-12-13, because a dozen answers a day stops a reader while they
are still working out what Ilmi is for; capped at 100,000 on 2026-12-17 by the operator, to hold
the per-reader bill down. The *unit* is the decision recorded here; the number is a dial and is
expected to move). Exceeding it is
a 429 carrying `limit`, `used`, `resetsAt` and `upgradeable: true`, so the channel renders the
refusal without inventing numbers.

## Consequences

What this gives up:

- **The last question of the day can overshoot the limit**, by at most one answer. The alternative
  is estimating cost in advance and refusing on a guess, which would sometimes refuse a question
  that would have fitted. Overshoot by one is the cheaper error.
- **A SUM on every question.** Indexed by `conversations_subject_idx` and trivial at this scale, but
  it is a database round trip in the hot path that a counter would not be. If it ever matters, the
  fix is a materialised daily total, and the messages table stays the thing it is derived from.
- **Null means "not recorded", and is read as zero spent.** Rows written before this existed, and
  any provider that reports no usage, are free. That errs toward letting someone ask rather than
  refusing them over a figure we never had — but it does mean a provider that silently stops
  reporting usage silently removes the limit. Worth an alert, not yet built; recorded in
  [[known-issues]].
- **UTC days.** Someone in Lahore has their allowance renew at 5am. Ilmi does not know a channel
  subject's timezone and deliberately holds nothing that would tell it.
- **No upgrade path exists.** The refusal says to upgrade and there is nothing to upgrade to. That
  is deliberate for now and is a visible promise the product has to keep.

## Related

[[adr-013-external-channel-subjects]] · [[adr-008-provider-port]] · [[known-issues]]
