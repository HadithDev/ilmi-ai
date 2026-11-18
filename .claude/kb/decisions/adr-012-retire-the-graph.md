---
title: "ADR-012: Retire Neo4j; Postgres is the corpus, Qdrant the index"
updated: 2026-11-18
status: accepted
supersedes: adr-002-neo4j-over-relational-graph, adr-011-vector-store-split
---

# ADR-012 — Retire Neo4j

Supersedes [[adr-002-neo4j-over-relational-graph]] and [[adr-011-vector-store-split]], one day after
the latter was written.

## Context

ADR-002 chose a graph because a hadith corpus *is* a graph: narrators transmit, kitabs group,
narrations reference verses. That reasoning was sound and remains sound. What it did not anticipate
is that the graph would also be asked to hold the vectors and the landing zone for everything
arriving upstream — three jobs, only one of which is a graph's.

ADR-011 moved the vectors to pgvector and explicitly rejected this option: *"Qdrant self-hosted on
ECS — another service to run, on a cluster already at one node. Revisit with books."* That was
right about the cost and wrong about the timing, because of an argument it did not consider.

**One question will eventually search hadith AND books together.** A narration and what a jurist
wrote about it belong in the same answer. Two stores means two score scales and no honest way to
fuse their rankings — a correctness problem in the one place this system cannot afford one. The
corpus has to share an index, and that index has to be one built for the job.

With the vectors gone, what remained in Neo4j was the narration itself, the per-language version
ledger, the enrichment work queue and the enrichment payload. None of those is a traversal.

## Decision

**Postgres is the corpus and the source of truth.** `hadiths`, `hadith_translations`, `narrators`,
`hadith_narrators`. It holds the text, the grade, the kitab, the per-language verification level,
the version ledger and the enrichment output.

**Qdrant is the index, and it is derived.** Four collections, one per kind. It can be dropped and
rebuilt from Postgres without re-ingesting upstream and — the point — without paying for enrichment
again, which is the only genuinely expensive step.

**Traversal is a join.** What retrieval needs is one or two hops: other narrations in the same
kitab, what else a narrator transmitted, the verse a narration comments on. `kitabSiblings` and
`sharedNarrator` in `corpus/queries.ts` do exactly that.

## What this gives up

- **Multi-hop traversal is now awkward.** Whether two isnads share a link, whether a chain holds
  end to end — `ilm al-rijal` is genuinely graph-shaped and a recursive CTE is a poorer tool than
  Cypher. This is a research capability, not a retrieval one, and nothing in the product needs it
  today. It is the thing most likely to bring a graph back.
- **The Qur'an and tafsir corpora have no projection.** 6,236 verses and 93,153 tafsir sections
  existed only in Neo4j and were never retrievable — the retriever searches hadith vectors and
  nothing else. Their ingest handlers now reject to the dead-letter queue rather than
  acknowledging, so nothing is lost when a projection is built. **This is a real gap**, and they
  are corpora 2 and 3 in the mission.
- **The relation events** (`relation.signed_off`, `relation.retracted`) likewise.
- **Path-level provenance has less to compute over.** `pathTier()` still takes the minimum across
  a path, and traversal still contributes edges to it, but there are far fewer kinds of edge.
- **ADR-002's reasoning was correct and is being set aside on grounds of scale, not of principle.**
  If the corpus ever needs the isnad as a first-class structure rather than as an attribution, this
  decision should be revisited rather than defended.

## What it buys

One datastore fewer to run, back up and reason about. A corpus that survives a store migration for
the price of a re-embed. And a single index that hadith and books can share, which is the thing
that made the decision unavoidable.

## Related
[[adr-002-neo4j-over-relational-graph]] · [[adr-011-vector-store-split]] · [[knowledge-graph]] ·
[[retrieval]] · [[system-overview]]
