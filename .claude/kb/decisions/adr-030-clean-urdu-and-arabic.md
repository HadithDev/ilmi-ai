---
title: "ADR-030: Answers are written at temperature 0.3, and a word from another language is repaired"
updated: 2026-12-26
status: accepted
---

# ADR-030 — Keep other languages out of Urdu and Arabic answers

Decided 2026-12-26, from a second reading of that day's writer comparison.

## Context

GLM 5.4 wrote seven of the finished Urdu and Arabic answers in that run. **Three had a stray token
from another language in them**: "qualità" (Italian), "رperPage" and "предостав" (Russian). The first
reading counted one. English answers had none. The meaning was intact each time, but a reader who
meets a Russian fragment in an answer about hadith has every reason to doubt the rest.

Two things were behind it. No temperature was sent, so OpenRouter used the models' own default of
**1**, where an unlikely token is picked now and then, and outside English there are more unlikely
tokens near the top. And nothing looked: the quote check reads quotations only.

## Decision

1. **`generation` and `quick` are written at temperature 0.3** (`WRITING_TEMPERATURE`). Planning,
   reading and routing are left at the default they were measured at ([[adr-028-plan-search-read]]).
2. **`strayWords` runs beside the quote check, on every route.** In an answer mostly in Arabic script
   it finds words joining Arabic and Latin letters, accented Latin words and any third script; in a
   sourced answer, also lower-case Latin words. Words in the question or sources, and capitalised
   Latin names, are allowed.
3. **It triggers the same single rewrite** by the writer's backup, told which words were wrong. The
   rewrite is kept if it quotes better, or quotes as well with fewer stray words. A bad quote always
   outweighs a stray word. If one is left, the reader is told.
4. **A comparison mode for Urdu and Arabic alone** (`compare-ur-ar`, about 20 questions), because five
   searched questions could not show how often this happens.

## Consequences

Given up:

- **Variety in phrasing.** At 0.3 the same question gets nearly the same answer each time. For answers
  bound to their sources that is no loss worth having back.
- **A rewrite takes seconds and costs a second answer** whenever the check fires, right or wrong.
- **A real foreign word can be flagged**, such as an English term in lower case that the question did
  not use. It costs a rewrite, not the answer.

The check knows scripts, not languages: an Urdu word in an Arabic answer, or a wrong Urdu word,
passes. Nor does it see an answer written wholly in English notes, as Kimi's were
([[adr-029-deepseek-backs-the-writer]]).

Revisit if `compare-ur-ar` shows another open model writing cleaner Urdu than GLM: a writer per
language would then be worth its complexity.

## Related
[[adr-029-deepseek-backs-the-writer]] · [[adr-018-open-models-per-job]] · [[guardrails]] · [[retrieval]] · [[known-issues]]
