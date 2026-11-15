---
title: "ADR-009 — Enrichment depth scales inversely with corpus size"
updated: 2026-11-15
status: accepted — not yet implemented (roadmap A4)
---

# ADR-009 — Enrichment depth per corpus

## Context

The multi-vector design — generated questions, scenarios and a summary per item, in three
languages, ~30 vectors each — is what closes the vocabulary gap for hadith. The temptation is to
apply it to everything.

The arithmetic refuses:

| Corpus | Items | Full enrichment | Chunk + embed |
|---|---|---|---|
| Hadith | ≤ 300,000 | ~9M vectors · ~36 GB | — |
| Books | ~8,500 × ~1,000 passages | **~255M vectors · ~1 TB** | ~8.5M · ~34 GB |

## Decision

The enrichment worker takes a **per-corpus profile** from the start.

- **Hadith** — full. Short, discrete, finite, and each item is high-value enough to justify a model
  call. The vocabulary gap is severe: a user's sentence and a 7th-century matn share no content
  words.
- **Books** — chunk and embed their own text. Three orders of magnitude more passages, and a book's
  prose is already far closer to how a person writes, so the gap is much narrower.
- **Qur'an and tafsir** — matn/text embedding plus summary. No generated questions: a verse's
  meaning is not ours to paraphrase into a question, and tafsir already explains.

## What this gives up

- **Uniformity.** Retrieval must handle items whose available vector kinds differ, and ranking
  cannot assume every candidate has a `question` vector.
- **Recall on books.** A book passage will be found by its own words or not at all. Accepted
  deliberately: the alternative does not fit on the hardware.
- **A simpler worker.** One pipeline would have been less code.

## Alternatives rejected

- **Full enrichment everywhere.** ~1 TB of vectors on a single Neo4j node. Not viable.
- **Chunk-and-embed everywhere.** Cheapest, and abandons the one mechanism that makes everyday
  hadith questions work. This is the whole product.
- **Decide later.** The profile shapes the worker's interface; retrofitting it means rewriting the
  pipeline books would already be flowing through.

## Related
[[enrichment]] · [[retrieval]] · [[roadmap]]
