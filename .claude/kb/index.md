---
title: Knowledge base index
updated: 2026-12-31
---

# Ilmi AI — knowledge base

Map of content. Notes are small and cross-linked on purpose: read the one you need, follow links
outward, don't load the whole vault.

**Read [[system-overview]] first, then [[roadmap]].** The roadmap is the plan of record — work that
does not serve the current phase does not go in.

## Start here

| Note | What it answers |
|---|---|
| [[system-overview]] | What this is, who it serves, how the pieces fit |
| [[roadmap]] | What phase we are in, and **what not to build yet** |
| [[working-agreement]] | How to change this repository without going off-plan |
| [[glossary]] | A term you do not recognise |

## Architecture

| Note | What it answers |
|---|---|
| [[system-diagram]] | The whole system in one picture, with what each boundary guarantees |
| [[knowledge-graph]] | Node labels, edges, rungs, tiers, indexes |

## Domain

| Note | What it answers |
|---|---|
| [[ingestion]] | How a book gets from upstream into the graph |
| [[enrichment]] | How embeddings are generated and stored, and why 30 per narration |
| [[retrieval]] | How a question finds its evidence |
| [[library]] | What the corpus holds, and the page that shows it |
| [[guardrails]] | Grounding, attribution, disagreement, the no-fatwa boundary |
| [[channels]] | How another product asks a question, and who owns the conversation |
| [[tafsir]] | The tafsir Ilmi owns: 107 QUL editions, their tables, the import log, and the files' quirks |
| [[question-bank]] | What Muslims ask on other platforms, ranked — and why answers never read it |

## Delivery

| Note | What it answers |
|---|---|
| [[local-dev]] | Getting it running, and seeding from production |
| [[ci-security-gates]] | What must pass before a deploy, the baselines, and what to do when it fails |
| [[runbooks]] | Sync a book · rebuild the graph · force a re-derivation · diagnose empty retrieval · compare models |

## Quality

| Note | What it answers |
|---|---|
| [[evaluation]] | The gold set, the metrics, and why today's baseline is meaningless |
| [[known-issues]] | What is broken or missing, with severity |

## Decisions

[[decision-register]] — every decision in one table, **with what it gave up**.

| ADR | |
|---|---|
| [[adr-001-read-only-consumer]] | Ilmi authors no religious content |
| [[adr-002-neo4j-over-relational-graph]] | Neo4j for the corpus |
| [[adr-003-bun-and-hono]] | Bun, TypeScript, no Python |
| [[adr-004-spa-over-ssr]] | SPA for the app, separate site for search |
| [[adr-005-epistemic-typing]] | Epistemic rung × provenance tier |
| [[adr-006-source-registry]] | A source registry, not a literal |
| [[adr-007-citation-union]] | Citation as a union, admitting what it does not know |
| [[adr-008-provider-port]] | One provider port for chat and embeddings |
| [[adr-009-corpus-enrichment-profiles]] | Enrichment depth scales inversely with corpus size |
| [[adr-010-book-scoped-enrichment]] | Book-scoped enrichment, triggered by a completion event |
| [[adr-011-vector-store-split]] | Vectors move to pgvector; the graph keeps what a citation is made of |
| [[adr-012-retire-the-graph]] | **Supersedes 002 and 011.** Postgres is the corpus, Qdrant the index, Neo4j is gone |
| [[adr-013-external-channel-subjects]] | Channels own their users; Ilmi stores an opaque, namespaced subject |
| [[adr-014-token-allowance]] | The daily allowance is tokens, summed from the messages table |
| [[adr-015-telegram-public-bot]] | Telegram is a public bot: per-user allowance plus a channel ceiling, private chats, answered out of band |
| [[adr-016-open-source-ci-security-gates]] | Open-source scanners gate every deploy; no paid GitHub Advanced Security |
| [[adr-017-route-before-retrieving]] | A router model picks chat / general / evidence before any search; depth is concise or detailed |
| [[adr-018-open-models-per-job]] | The model is chosen per job by env var; open models only after a 30-question comparison (Claude fallback superseded by 025) |
| [[adr-019-glm-writer-and-models-in-repo]] | GLM 5.4 writes the answers; the model per step is set in `infra/ecs/models.json` and applied at deploy |
| [[adr-023-question-bank-in-ilmi]] | The harvested question bank lives in Ilmi's Postgres, never in a vector index; carved out of ADR-022 |
| [[adr-024-tafsir-lives-in-ilmi]] | Tafsir lives in Ilmi's database; QUL's is imported here; Muslim Tube reads tafsir from Ilmi |
| [[adr-026-tafsir-import-append-only]] | Tafsir is imported append-only from a committed manifest of QUL links, checked by md5, one verified transaction per edition |
| [[adr-027-open-models-only]] | No Claude anywhere: open default and open fallback for every job, OpenRouter the only provider |
| [[adr-028-plan-search-read]] | Plan, search by meaning and word, rank once, read each hadith, look again; why no graph |
| [[adr-029-deepseek-backs-the-writer]] | GLM 5.4 writes, DeepSeek V4 Pro backs it, a rewrite must be better to replace |
| [[adr-030-clean-urdu-and-arabic]] | Answers written at temperature 0.3; a word from another language is found and repaired |
| [[adr-031-reader-plan-from-the-channel]] | Muslim Tube names the reader's plan; admins unlimited, Plus a larger allowance |

## Related

The upstream system has its own vault covering the corpus, the verification pipeline and the shared
AWS account. It lives in the `hadith_translation_backend` repository at `docs/kb/` — reference it by
name — wiki links do not resolve across repositories.
