---
title: The knowledge graph — nodes, edges, rungs and tiers
updated: 2026-11-18
---

# The knowledge graph

> **⚠️ Neo4j is retired.** Narrations live in Postgres (`packages/core/src/corpus/`) and vectors in
> Qdrant (`packages/core/src/vectors/qdrant.ts`). The graph package has been deleted. Anything
> below describing Cypher, bolt, `:Hadith` nodes or `NEO4J_*` configuration is a record of how this
> used to work, not of how it works. See [[adr-012-retire-the-graph]].

Neo4j holds the corpus. It is **derived and disposable** — every node is rebuildable by replaying
the sources, which is why a schema change is a rebuild rather than a migration.

Schema as code: `packages/core/src/graph/schema.ts`. Writers: `upsert.ts` (live, one event),
`batch.ts` (backfill, `UNWIND`), `scripture.ts` (Qur'an and tafsir).

## Node labels

Counts measured on the local stack 2026-11-15.

| Label | Count | Rung | Key |
|---|---|---|---|
| `Hadith` | 12,367 | `transmitted` | `hadithId` |
| `Verse` | 6,236 | `revelation` | `verseKey` — `"4:34"` |
| `Surah` | 114 | — | `number` |
| `TafsirSection` | 93,153 | `interpretation` | `sectionId` |
| `TafsirEdition` | 15 | `interpretation` | `editionId` |
| `Chapter` (kitab) | 151 | `transmitted` | `chapterKey` — **scoped by collection** |
| `Collection` | 3 | `transmitted` | `name` |
| `Narrator` | 0 | `transmitted` | `narratorId` |
| `Embedding` | **0** | — | — |
| `Concept` · `Scenario` · `Topic` | 0 | derived | declared, unwritten |

`Chapter.chapterKey` is `"<collection>::<name>"` because *The Book of Fasting* exists in several
collections and they are different kitabs with different contents. A global key would merge them
and make every traversal through a chapter cross collections.

## Edges

| Edge | Count | Meaning |
|---|---|---|
| `COMMENTS_ON` | 93,153 | TafsirSection → Verse |
| `FROM_EDITION` | 93,153 | TafsirSection → TafsirEdition — carries the attribution |
| `IN_COLLECTION` | 12,518 | Hadith / Chapter → Collection |
| `IN_CHAPTER` | 12,367 | Hadith → Chapter |
| `IN_SURAH` | 6,236 | Verse → Surah |
| `REFERENCES_VERSE` | 176 | Hadith → Verse — **asserted upstream, never derived** |
| `NARRATED_BY` | 0 | Hadith → Narrator, ordered |
| `HAS_EMBEDDING` | 0 | Hadith → Embedding |
| `ABROGATES` · `QUALIFIES` · `APPARENT_CONFLICT` · `EXPLAINS` | 0 | juristic, **scholar-signed upstream only** |

## The two axes

Every node and edge carries both. See [[adr-005-epistemic-typing]] for the reasoning and what it
gave up.

**`rung`** — what kind of claim this is. `revelation` → `transmitted` → `interpretation` →
`reasoned` → `derived`. Governs the words an answer may use about it.

**`tier`** — where it came from. `sovereign` (citable) or `fed` (a lead, never evidence).

**A path carries the lowest tier of anything along it**, nodes and edges alike. This is the single
most important rule in the system: fed data is more dangerous as a *connector* than as a source,
because a derived edge joining two sovereign texts leaves both endpoints checking out while the
reasoning that joined them was invention. `pathTier` in `packages/contracts/src/domain.ts`.

## Verification, the third property

Not a rung and not a tier. `verification_matn_<lang>` on a `Hadith` is `ai_checked` or
`human_verified` — same kind of claim from the same source, differing only in who read it.

Written **per language**, because each is reviewed independently upstream: a narration's English can
be human-verified while its Urdu is only machine-checked, and an answer quoting the Urdu must not
inherit the English's assurance.

## Indexes

25 declared, all ONLINE. Constraints on every key; property indexes on `grade`, `tier`, `collection`,
`reference`, `surah`, `language`; full-text over hadith text, verse text, tafsir content and kitab
names; one vector index per `VectorKind` at **1024 dimensions, cosine**.

⚠️ **The full-text property names must match what the writers actually write.** They did not once —
the hadith index was declared over `matnAr`/`matnEn` while ingestion writes `matn_ar`/`matn_en`, so
it indexed nothing and reported ONLINE at 100%. `applySchema` now detects that drift and
`schema.test.ts` guards it without needing a database. See [[known-issues]].

## Related

[[ingestion]] · [[enrichment]] · [[retrieval]] · [[adr-005-epistemic-typing]] · [[adr-002-neo4j-over-relational-graph]]
