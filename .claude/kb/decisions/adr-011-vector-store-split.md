---
title: "ADR-011: Vectors leave the graph, into Postgres"
updated: 2026-11-17
status: accepted
---

# ADR-011 — Vectors leave the graph, into Postgres

## Context

Vectors lived in Neo4j beside the narrations, which was the right call while the corpus was a
demonstration. It does not survive the first real book.

Each vector is 1,024 floats — 4 KB. `ilmi-neo4j` runs with a **1 GB page cache** against a 2 GB
heap in a 6 GB container. Sahih Bukhari alone is ~208,000 vectors, about **0.85 GB raw before HNSW
overhead**, and the page cache also has to hold the node and relationship store it is sharing with.
The graph does not break at six collections; it breaks at one.

Measured on the live instance 2026-11-17:

| corpus | vectors | raw size |
|---|---|---|
| now — 34 narrations | 986 | 4 MB |
| Bukhari complete | 208,365 | 0.85 GB |
| all six Sihah Sitta | 1,015,000 | 3.9 GB |
| 50,000 books | 50,000,000 | 191 GB |

The decision had to be made **before** loading Bukhari, not after, because the alternative is a
migration of a quarter of a million rows during the one operation we most want to be boring.

## Decision

**Split the job.** Vectors move behind a `VectorStore` port, and the default implementation is
**pgvector on the existing RDS instance**. The graph keeps everything a citation is made of —
grade, tier, rung, kitab, narrators, the text itself — and `hadithId` is the join.

`hadith-prod-pg` runs Postgres 15.18 with **pgvector 0.8.2 available**, so this adds no vendor, no
credential and no second system to keep alive. The extension was enabled and the table is owned by
the `ilmi` role.

Four **partial** HNSW indexes, one per kind, rather than one index filtered by kind. pgvector
applies a `WHERE` after the index scan by default, so a filtered search over a shared index returns
fewer than `k` rows — sometimes none — without erroring. The graph store had the same bug in
another form: all four vector indexes were declared over one label and property, Neo4j kept the
first and **skipped the rest without error**, and three of four kinds had no index while reporting
ONLINE at 100%.

## What this gives up

- **A dedicated store would be faster and would scale further.** Turbopuffer, Qdrant and Vespa are
  built for this; Postgres is not. We are choosing the thing we already run over the thing designed
  for the job, and buying roughly two orders of magnitude rather than four.
- **Vectors and narrations are now in two systems**, so they can disagree. A vector whose narration
  was deleted is a dangling row. Mitigated rather than solved: the retriever hydrates from the
  graph and already drops ids it cannot resolve.
- **`db.t4g.medium` is 2 vCPU and 4 GB.** Comfortable for Bukhari, tight for all six collections,
  wrong for books. An instance upsize is a known future cost, not a surprise.
- **Switching stores does not move data.** The new store is empty until the corpus is re-embedded,
  and an empty store answers nothing while reporting perfect health. This is a deliberate
  operation, never a flag to flip.

## What it preserves

Re-embedding is cheap — about **a cent per million tokens** — because enrichment output is stored
on the narration. The expensive step, one model call per narration, is never repeated. Both stores
derive the same `embedding_id` so a corpus moves between them without re-deriving anything;
`vectors/key.test.ts` guards that.

## Alternatives considered

| option | why not |
|---|---|
| Keep Neo4j, raise the page cache | Buys one collection. The arithmetic runs out at Bukhari + Muslim, and we would be having this conversation again in a fortnight |
| Turbopuffer | What Agentset uses, and genuinely better at the job. Rejected *for now*: a new vendor, a new credential, and data leaving infrastructure we control, to solve a problem we do not have until books |
| Qdrant self-hosted on ECS | Another service to run, on a cluster already at one node. Revisit with books |
| pgvector in a separate database | No benefit over a table in the database we already migrate |

## Related
[[adr-008-provider-port]] · [[adr-009-corpus-enrichment-profiles]] · [[retrieval]]
