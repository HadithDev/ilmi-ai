---
title: "ADR-022: Hadith Translation owns the source corpus; Ilmi holds derived data only"
updated: 2026-12-17
status: accepted · question bank carved out by adr-023, tafsir part superseded by ADR-024
---

# ADR-022 — Who owns which data

> **The question bank is the exception:** the operator chose on 2026-12-17 to keep it in Ilmi.
> See [[adr-023-question-bank-in-ilmi]].
>
> **Tafsir part superseded by [[adr-024-tafsir-lives-in-ilmi]]** (2026-12-17): tafsir, QUL's
> included, is imported into Ilmi's own database, and Muslim Tube takes tafsir from Ilmi.

The same decision is recorded in Hadith Translation and here. The canonical copy is ADR-018 in the
Hadith Translation backend repository (`docs/kb/decisions/adr-018-one-writer-per-data-kind.md`);
this note records what it means for Ilmi.

## Context

Three systems, two developers, and data started to repeat. Hadith already had one writer: Hadith
Translation imports and checks it, and Ilmi receives `PROCESSED` narrations one way. The Qur'an
exists twice: Hadith Translation's `Verses` and `VerseTafseerSections`, which Ilmi bootstraps from,
and a separate copy in Muslim Tube seeded from quran.com and QUL. New corpora — books, QUL
datasets, the scraped question bank — had no agreed home.

The operator chose on 2026-12-13 to make Hadith Translation the home of source content, and settled
the details on 2026-12-17: Muslim Tube's Qur'an and all its other data stay where they are,
untouched.

## Decision

- **Hadith Translation** is the home of the source corpus and of every new one. Its importers are
  where a book, a QUL dataset or the question bank first lands.
- **Ilmi holds derived data only** — embeddings, enrichment, conversations, token allowances. This
  is [[adr-001-read-only-consumer]] stated for every corpus, not just hadith. **Ilmi imports
  nothing from a third party directly**; this replaces the earlier idea of pulling QUL straight in.
- **Muslim Tube** keeps everything it holds, its own Qur'an included.
- The databases stay separate.

## Consequences

- A gold-set question (B1) drawn from the scraped question bank is read from Hadith Translation,
  not stored here as source.
- **Two Qur'an copies remain, by choice.** A verse in an Ilmi citation can read differently from
  the same verse in Muslim Tube's reader, because the two come from different sources (not
  measured). Accepted, not a defect; a measured problem would be a new decision.

### What it gave up

- **Speed for new corpora.** A dataset Ilmi wants waits for an importer in Hadith Translation, a
  dashboard built for checking hadith.
- **Ilmi as the one API apps read from.** Suggested by the operator on 2026-12-13: Ilmi already
  holds hadith, Qur'an and tafsir, runs on Bun, and Muslim Tube already calls it. Rejected on
  2026-12-17. It would also have made Muslim Tube depend on a store designed to be disposable, on
  the same single node. Moving importing, checking and media into Ilmi was rejected too: a rewrite,
  and Ilmi must never hold unverified rows.
- **A single Qur'an.** Possible only by re-feeding Muslim Tube's tables, which the operator ruled
  out.
- **One database.** Rejected: one ECS node, very different load profiles, and a second team's
  schema changes on the pipeline's tables.

### Revisit if

The corpus outgrows Hadith Translation and a separate content service earns its keep.
