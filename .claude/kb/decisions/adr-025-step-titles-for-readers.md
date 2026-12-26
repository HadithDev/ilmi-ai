---
title: "ADR-025: The work trail speaks to the reader, not to us"
updated: 2026-12-26
status: accepted
---

# ADR-025 — Step titles are written for readers

## Context

The live trail ([[adr-020-live-work-trail]]) shipped with titles in our own vocabulary: "Checking
whether these 5 narrations answer the question", "1 of 3 quotations did not match the narrations;
rewrote the answer and it now quotes them exactly", each beside a model id such as `glm-5.4` and a
duration. On 2026-12-26 the operator asked for "the working of the models" to be renamed to
"something better for users, something more humanly", and approved the wording in the design for
Muslim Tube's new answer screen.

## Decision

1. **Titles are short sentences a reader would say.** "Looking through the hadith library", "Found 5
   hadith that might help", "Checking if they answer your question", "Double-checking the quotes".
   No "evidence", "narrations", "sources" or "classify", and no word counts.
2. **ADR-020's rule is unchanged: a title is still chosen from what the code just observed**, and a
   step that did not run is still never shown. Only the words changed. Every failure keeps its own
   title, including the one where a rewrite still misquotes: "A quote may not match exactly, so
   please read the hadith itself".
3. **The titles stay in one place, `agent.ts`**, so every channel gets the same words. A channel
   does not translate or re-map them.
4. **The model id and duration stay in the `step` payload, and showing them is the channel's
   choice.** Muslim Tube shows neither. Ilmi's own web app still shows both.

## Consequences

- **Precision is given up in the title**: how many phrasings were searched, how many narrations the
  writer read, how many quotations failed out of how many. The phrasings, references and failed
  quotations are still in `detail`.
- **Muslim Tube readers can no longer see which model answered.** ADR-020 accepted public model ids
  as part of "what it actually is doing"; that now holds for Ilmi's web app and the stored trail
  only.
- **Old answers keep their old titles.** Trails are stored as they ran and are not rewritten.
- The titles are still English whatever the answer language ([[known-issues]]).

## Related
[[adr-020-live-work-trail]] · [[channels]] · [[retrieval]]
