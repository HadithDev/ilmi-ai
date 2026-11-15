# Ilmi AI

**A sovereign Islamic knowledge engine.** A question goes in; an answer comes out built only from
verified sources held in our own database, with every claim traceable to a specific text the reader
can go and check.

Ask in Arabic, Urdu or English. Get religious context and references — **never a ruling**.

---

## Status

**The corpus is real. The answer path is not.** `POST /v1/ask` returns `501` by design.

| | |
|---|---|
| **Built and exercised against production** | Hadith, Qur'an and tafsir in the graph · the ingestion path · the epistemic model · kitab navigation · keyword search |
| **Specified and unbuilt** | Embeddings · enrichment · retrieval · the answering agent |
| **In the graph today** | 12,367 narrations · 6,236 verses · 93,153 tafsir sections · 151 kitabs |
| **Deployed** | Nothing. No ECS service, no image repository |

Honest detail, with severities: [`known-issues`](.claude/kb/quality/known-issues.md).

## Who it is for

**Anyone, anywhere.** A teenager with a real situation and nobody to ask. They want to know what
the evidence says about *their* case, in their language, in words they can use — not a
bibliography.

**Researchers.** Students and PhDs who need the corpus navigable, the citations exact, and a run
reproducible months later.

One engine answers both at **different depths over the same evidence** — never by keeping two
versions of the truth.

## The four rules

1. **Ilmi authors no religious content.** It consumes and derives. Derived material is marked
   derived and may never be cited as evidence. So the datastore is **disposable** — rebuildable by
   replaying the sources.
2. **Hallucination is catastrophic.** Only texts retrieved in the current request may be quoted or
   reasoned over. *"I don't have verified evidence for this"* is a complete answer.
3. **Not all knowledge is the same kind of knowledge.** Every node carries a *rung* —
   `revelation` → `transmitted` → `interpretation` → `reasoned` → `derived` — and the rung governs
   the words an answer may use. A commentator's reading is never phrased as revelation.
4. **Religious context, never a ruling.** Name the scholar. Never flatten a disagreement.

## The corpora, in order

| # | Corpus | State |
|---|---|---|
| 1 | **Hadith** | 12,367 narrations · current focus |
| 2 | **Qur'an** | 6,236 verses, complete, with English and Urdu |
| 3 | **Tafsir** | 93,153 sections across 15 editions · unreviewed |
| 4 | **Books** | thousands, eventually. Not started |

## Layout

```
apps/       web · website · server · ingest      ← thin deployables, no logic
packages/   contracts · core · ui                ← where the system lives
eval/       gold · harness · reports             ← how quality is judged
infra/      docker · ecs
.claude/kb/                                      ← the plan of record
```

## Getting started

```bash
bun install
docker compose up -d     # postgres · neo4j · redis · localstack
bun run typecheck
bun test
bun run dev              # server on :3000
```

Nothing connects at boot, so dummy values are enough to exercise routes. Seeding the graph from
production and the full environment table: [`local-dev`](.claude/kb/delivery/local-dev.md).

## Documentation

**The knowledge base is the plan of record, not reference material.** Start at
[`.claude/kb/index.md`](.claude/kb/index.md).

| Read | For |
|---|---|
| [`system-overview`](.claude/kb/system-overview.md) | What this is and how it fits together |
| [`roadmap`](.claude/kb/roadmap.md) | The phases, and what is deliberately not being built yet |
| [`system-diagram`](.claude/kb/architecture/system-diagram.md) | The whole thing in one picture |
| [`working-agreement`](.claude/kb/working-agreement.md) | How to change this repository |
| [`decision-register`](.claude/kb/decisions/decision-register.md) | Every decision, and what it gave up |

Contributors — human or agent — read `CLAUDE.md` first. Every change updates the docs in the same
commit; `bun run kb:check` verifies the vault's links.

## Stack

Bun · Hono · TypeScript throughout, **no Python**. Neo4j 5 Community for the corpus and its vectors;
Postgres for accounts and conversations. Vite + TanStack for the app. Zod at every boundary — one
schema is the runtime validator, the compile-time type, and the model's structured-output schema.

Why each: [`adr-002`](.claude/kb/decisions/adr-002-neo4j-over-relational-graph.md),
[`adr-003`](.claude/kb/decisions/adr-003-bun-and-hono.md),
[`adr-004`](.claude/kb/decisions/adr-004-spa-over-ssr.md).

## A note on what this is not

Ilmi does not issue fatwas and does not resolve scholarly disagreement by choosing a side. Most
real questions turn on circumstances it cannot know. The right answer names what the evidence
addresses, says what turns on details only a person can establish, and points to a qualified
scholar for anything binding.
