---
title: "ADR-020: Show the agent's real work trail, live, and store it with the answer"
updated: 2026-12-13
status: accepted
---

# ADR-020 — The live work trail

> The wording of the titles, and whether a channel shows the model id, are now
> [[adr-025-step-titles-for-readers]] (2026-12-26). The rest stands.

## Context

The operator (Ahmad) asked on 2026-12-13 for the answer screens in Ilmi and Muslim Tube to show
what the agent is doing while it answers, the way ChatGPT and Claude do, with two conditions in his
words: it "cannot be hard coded, it needs to be what it actually is doing", and readers "should be
able to see the trail of work".

What existed was a `status` SSE event carrying a bare stage string ("searching the corpus",
"writing"). It was not live either: `answerStream` collected stages during planning and replayed
them after planning finished, so "searching" and the judge's work arrived together, after both were
over. Nothing of it was stored.

## Decision

1. **Steps are opened and closed by the code doing the work**, through a `Trail`
   (`packages/core/src/agent/trail.ts`). Each title is chosen from the outcome the code just
   observed — the route chosen, how many narrations came back, the judge's verdict, how many
   quotations matched. A step that did not run is never shown. There is no list of stages anywhere.
2. **The specifics are real data**: the phrasings searched, the references found (with kitab), the
   extra searches the expander planned and what they added, the stray citation markers removed,
   the quotations that failed the check.
3. **Two short model-written reasons**, produced as part of output the agent already needed: the
   router returns a `reason` field (strict schema), and the judge replies `word — sentence`. Only
   the word decides; anything not starting with `sufficient` or `none` still reads as `partial`.
4. **The model that actually served each step** is reported by the LLM client (`onModel`), after
   any fallback, so a step answered by Claude after the open model failed says so.
5. **Live**: `answerStream` drains a queue while planning runs (`createLiveQueue`). A step is sent
   as `{type:"step"}` when it starts and again when it ends, under the same id; clients upsert.
   The old `status` event is still sent for each running step, for clients that predate `step`.
6. **Stored**: `AskResponse.trail` (defaulted to `[]`), persisted to `messages.trail` (migration
   `0008_message_trail`, nullable jsonb). Both channels' conversation routes return it, so history
   reopens the trail exactly as it ran.

## Consequences

- **No chain-of-thought is shown.** This is the main thing given up. GLM 5.4 and DeepSeek can
  stream raw reasoning, which is what makes the big chat products feel like they "think". Raw
  reasoning can recall a hadith from memory, and showing it would put unverified religious text in
  front of a reader under Ilmi's name, against rule 2 in `CLAUDE.md`. Revisit only with a filter
  that can guarantee no quotation reaches the reader, which does not exist.
- **Two prompts changed.** The router and judge each emit a sentence more, a few dozen output
  tokens per answer on the two cheapest models. The router's `reason` is required by the strict
  schema, so an endpoint that drops it fails schema validation and falls back exactly as before.
  The judge's verdict parsing is unchanged in effect. Neither change is measured against the gold
  set (there is none, see [[roadmap]] B1).
- **The trail is English** whatever the answer language. Urdu and Arabic readers see English step
  titles; reasons may be in either.
- **The model ids are public now**: every reader sees `glm-5.4`, `deepseek-v4.1-flash`. Accepted as
  part of "what it actually is doing".
- **The expander is summarised, not streamed per round.** Its rounds run inside
  `createEvidenceExpander`; the step opens before it and closes with what it returned. Streaming
  each round needs a callback into `retrieval/agentic.ts`.
- **Non-streaming channels** (Telegram) record the trail but do not show it.
- Rows from before this decision have `trail = null` and show no trail.

## Related
[[adr-017-route-before-retrieving]] · [[adr-019-glm-writer-and-models-in-repo]] · [[retrieval]] · [[channels]] · [[guardrails]]
