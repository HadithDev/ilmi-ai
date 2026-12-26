---
title: "ADR-017: Route a message before retrieving for it"
updated: 2026-12-26
status: accepted · search half superseded by ADR-028
---

# ADR-017 — Route before retrieving

## Context

Every message used to take the same path: search, judge sufficiency, generate with Opus, validate
citations. That is wrong for two kinds of message, and was measured wrong on 2026-12-12:

- **Small talk and questions about Ilmi.** Telegram's "what can you help me with?" failed with
  OpenRouter HTTP 402 ("requested up to 16000 tokens, but can only afford 2523"). OpenRouter
  reserves credit for the whole `max_tokens` before generating, and the cap was a flat 16,000 for
  every answer. A greeting paid the reservation of a research answer, and an account with low
  credit failed the smallest question first.
- **Questions that need no religious evidence.** The operator (Ahmad) decided on 2026-12-12 that
  these may be answered from the model's own knowledge, labelled as such. Before that the only
  options were a refusal or a search that returns nothing relevant.

There was also no conversation history, so "and what about the second one?" had no referent, and
the agent searched only the raw question once.

## Decision

1. **A Haiku router (job `route`) runs before any search** and picks one of three routes:
   - `chat` — small talk, questions about Ilmi. Answered by Haiku (job `quick`) from a live library
     description. No search, no judge.
   - `general` — needs no religious evidence. Answered by Opus under `GENERAL_RULES`: never quotes
     a hadith or verse, never says what Islam permits or requires, never rules. Labelled "General
     answer, not from Ilmi's verified sources".
   - `evidence` — everything religious. Searched, judged, written, citation-validated as before.
2. **The router fails toward `evidence`** on any error or unparseable reply.
3. **The raw question is searched speculatively in parallel with the router**, and the result is
   used only if the route is `evidence`, so routing adds no latency to the common path.
4. **Depth is a request field**, `concise` (default) or `detailed`, and sets the budget
   (`DEPTH_BUDGET`): concise is 5 narrations, 1,500 output tokens, no reasoning; detailed is 10
   narrations, 6,000 tokens, medium effort, plus gap-driven extra search rounds and kitab/narrator
   traversal. The router may raise or lower depth per message. `JOB_CONFIG.generation` is now a
   6,000 ceiling, not the flat cap.
5. **History is context, not a source**: the last 6 turns are loaded, the router sees 4 and the
   writer 4 (clipped), labelled so it cannot be cited.

## Consequences

- **Given up: the strict rule "answer only from retrieved sources".** The `general` route relaxes
  it on purpose, on the operator's decision of 2026-12-12. The guardrails are narrower there (no
  quotation, no ruling, visible label) but they are prompt rules, not mechanical gates; nothing
  validates a general answer the way the citation validator validates an evidence one.
- **Given up: a guarantee that a religious question is searched.** A router can misroute. Failing
  toward `evidence` covers errors, not confident mistakes. A religious question sent to `general`
  produces an unsourced answer. **Unmeasured** — there are no route labels in the gold set
  ([[known-issues]]).
- **One extra Haiku call per message**, and the speculative search still touches the vector store
  for messages that turn out to be `chat` or `general`.
- **More moving parts per answer**: up to four phrasings searched and merged round-robin (scores
  from different queries are not comparable, so they are not fused by score).
- **Considered and rejected: a free tool-calling agent** in which Opus calls `search_hadith` itself.
  Cost and latency would vary per question, and guaranteeing that every claim was validated against
  retrieved ids becomes harder when the model decides what was retrieved. Revisit when Qur'an,
  tafsir and books become separately searchable tools, where choosing among tools is the problem.

## Related
[[retrieval]] · [[guardrails]] · [[channels]] · [[adr-001-read-only-consumer]] · [[adr-014-token-allowance]]
