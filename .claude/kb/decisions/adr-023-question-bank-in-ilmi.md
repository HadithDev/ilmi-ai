---
title: "ADR-023: The question bank lives in Ilmi's database"
updated: 2026-12-17
status: accepted
---

# ADR-023 — The question bank lives in Ilmi

**Carves one dataset out of [[adr-022-one-writer-per-data-kind]].** That ADR, accepted the same day,
names Hadith Translation as where "the question bank first lands". Two minutes after it was
recorded the operator asked for the opposite, in words: *"run it and keep it in a new table in
ilmi"* (2026-12-17). This records that choice rather than leaving the code to diverge silently.

## Context

The operator wants the questions Muslims most often ask, collected from other platforms and ranked,
to decide what to build and make next, and as the real-phrasing input the gold set ([[evaluation]],
roadmap B1) has always lacked. On 2026-12-13 he chose licence-clean sources first (Reddit's free API
is non-commercial only), and said Ilmi's own conversations are not worth mining yet because nobody
uses it.

The question bank is not scripture and is not cited: it is other people's questions. That is the
difference from the corpora ADR-022 is about.

## Decision

- Three new tables in Ilmi's Postgres: `asked_questions`, `asked_question_clusters`,
  `question_harvests` (migration `0009`). See [[question-bank]].
- Sources: Islam Stack Exchange and published Hugging Face datasets (default `minhalvp/islamqa`;
  `IslamQA/islamqa`, the first choice, cannot be read through the dataset server — [[question-bank]]).
  The question text, a link and engagement numbers only — never an answer, never an author.
- The harvest runs as a one-off ECS task on the `ilmi-server` image, started by
  `.github/workflows/harvest-questions.yml`, like the model comparison.
- Clustering is in memory, re-embedding every question with bge-m3 on each run. No vector is
  stored, in Postgres or Qdrant, so nothing in retrieval can find a question.

## Consequences

- **Nothing reads these tables at answer time.** A question is `derived`-or-lower on the rung of
  [[adr-005-epistemic-typing]] and may never be evidence; keeping it out of every vector collection
  enforces that structurally, not by convention.
- Still disposable, as rule 1 requires: a harvest rebuilds everything from the sources.
- Cost per run: about 20 tokens a question at $0.01 per million — under a cent (estimated, not
  billed yet).

### What it gave up

- **One home for collected data.** ADR-022's point was one writer per data kind; this is a second
  place third-party data enters the system. Hadith Translation does not hold the question bank,
  and a gold set built from it reads from here, not from there as ADR-022 said.
- **"Ilmi imports nothing from a third party directly"** no longer holds without exception.
- **Stored vectors.** Re-embedding every run costs a cent and a few minutes; keeping vectors would
  have allowed incremental runs but put question vectors next to evidence vectors.
- **Reddit, Quora and Ilmi's own logs** as sources, for now.

### Revisit if

Hadith Translation grows a general importer for third-party datasets, or the bank starts feeding a
user-facing surface (an FAQ, suggested questions) — then it is content, and ADR-022's reasoning
applies to it in full.
