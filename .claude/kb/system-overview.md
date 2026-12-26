---
title: System overview — read this first
updated: 2026-12-26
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
| 1 | **Hadith** | Hadith Translation system | 6 books · 33,334 hadith · 97,282 translations · 22,127 enriched (measured 2026-12-12) · current focus |
| 2 | **Qur'an** | Hadith Translation system | 6,236 verses, complete, with en + ur |
| 3 | **Tafsir** | **Ilmi itself** — imported here from QUL and from Hadith Translation's 15 editions ([[adr-024-tafsir-lives-in-ilmi]]) | **107 QUL editions, 462,363 sections** in Postgres ([[tafsir]]); not searched yet. The earlier 15 went with Neo4j ([[adr-012-retire-the-graph]]) |
| 4 | **Books** | not yet sourced | thousands, eventually. **Not started.** |

**Do not build anything that assumes hadith is the only corpus.** See
[[adr-006-source-registry]].

## How the pieces fit

```
Hadith Translation (the source)
   │  operator picks ONE book, per-book sync run
   ▼
PublicationOutbox ──► relay ──► SQS ──► apps/ingest ──► Postgres (narrations)
                                                             │
                                          apps/enrich ◄──────┤  questions · scenarios · summaries
                                               │                (derived, stored on the narration)
                                               ▼
                                     embed once per text ──► Qdrant (4 collections, one per kind)

apps/server ──► router + search plan ──► search (Qdrant + Postgres words → gate → rerank) ──► read each ──► writer ──► answer
     ▲                                                                                    │
  web · telegram · muslimtube channels  ◄─────────────────────────────────────────────────┘

Postgres: narrations, enrichment output, accounts, conversations, feedback, question bank  ← the source of truth here
Qdrant:   vectors only                                                      ← derived, rebuildable from Postgres
```

Every model is open-weight and reached through OpenRouter, each job with an open fallback
([[adr-027-open-models-only]]; the list is in [[retrieval]], "Models per step").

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

As of 2026-12-12 the whole path runs and is deployed: ingest, enrichment, retrieval and the agent
loop (router, depth budgets, quotation check) answer through `POST /v1/ask`, Telegram and the Muslim
Tube channel. **Hadith only** — Qur'an and tafsir are held in the source but not searched. The
retrieval loop is **unmeasured**: the gold set is placeholders ([[evaluation]]), so no recall number
exists and the router has never been scored. The live Qdrant store has **no backup**. See
[[known-issues]] and [[roadmap]].
