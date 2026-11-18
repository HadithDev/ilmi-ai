---
title: System overview — read this first
updated: 2026-11-18
---

# System overview

**A sovereign Islamic knowledge engine.** A question goes in; an answer comes out built only from
verified sources held in our own database, with every claim traceable to a specific text the reader
can go and check.

If you read one more note after this, read [[roadmap]] — it says what phase the work is in and what
is deliberately not being built yet.

## Two audiences, one engine

| | Wants | Served by |
|---|---|---|
| **Anyone, anywhere** | "Did I do this wrong?" · "What is the sunnah way of this?" — a real situation, in their language, in words they can use | `cite` and `explain` modes · short answers, visible sources |
| **Researchers** | A navigable corpus, exact citations, a run reproducible months later | `context` mode · graph traversal · saved runs with a corpus watermark |

They pull in opposite directions. The engine serves both by answering at **different depths over
the same evidence** — never by keeping two versions of the truth.

## The corpora, in order

| # | Corpus | Source | State |
|---|---|---|---|
| 1 | **Hadith** | Hadith Translation system | 12,367 narrations ingested · current focus |
| 2 | **Qur'an** | Hadith Translation system | 6,236 verses, complete, with en + ur |
| 3 | **Tafsir** | Hadith Translation system | 93,153 sections · 15 editions · unreviewed |
| 4 | **Books** | not yet sourced | thousands, eventually. **Not started.** |

**Do not build anything that assumes hadith is the only corpus.** See
[[adr-006-source-registry]].

## How the pieces fit

```
Hadith Translation (the source)
   │  operator picks ONE book, per-book sync run
   ▼
PublicationOutbox ──► relay ──► SQS ──► apps/ingest ──► Qdrant
   │                                         │            graph + vectors
   │ book.sync_completed                     │
   └──────────────────────────► reconcile ───┤
                                apps/enrich ─┘
                                questions · scenarios · summaries → embed

                     apps/server ──► retrieval ──► the agent ──► answer
                          ▲                                        │
                     web · website · (telegram, mobile later)  ◄───┘

Postgres: accounts · conversations · feedback   ← the irreplaceable half
Qdrant:    the corpus                            ← derived, disposable, replayable
```

## The four rules

Stated in full in `CLAUDE.md`; repeated here because everything else follows from them.

1. **Ilmi authors no religious content.** It consumes and derives. Derived material is marked
   derived and may never be cited as evidence. Corollary: the datastore is **disposable** —
   rebuildable by replaying the sources.
2. **Hallucination is catastrophic.** Only texts retrieved in the current request may be quoted or
   reasoned over. "I don't have verified evidence for this" is a complete answer.
3. **Not all knowledge is the same kind of knowledge.** Every node and edge carries a *rung* and a
   *tier* — see [[knowledge-graph]] and [[adr-005-epistemic-typing]].
4. **Religious context, never a ruling.** Name the scholar; never flatten a disagreement.

## Where things live

| Looking for | Go to |
|---|---|
| What phase we are in, what not to build yet | [[roadmap]] |
| How to work in this repo without going off-plan | [[working-agreement]] |
| Node labels, edges, rungs and tiers | [[knowledge-graph]] |
| How a book gets from upstream into the corpus | [[ingestion]] |
| How embeddings are made and stored | [[enrichment]] |
| How a question becomes an answer | [[retrieval]] · [[guardrails]] |
| Why something is the way it is | [[decision-register]] |
| What is broken or missing right now | [[known-issues]] |
| Running it locally | [[local-dev]] |
| A term you do not recognise | [[glossary]] |

## Honest status

The corpus, the corpus, the ingestion path and the epistemic model are **built and exercised against
production data**. Everything that turns the corpus into an answer — embeddings, enrichment,
retrieval, the agent — is **specified and unbuilt**. `POST /v1/ask` returns 501.

Nothing is deployed to AWS. See [[known-issues]].
