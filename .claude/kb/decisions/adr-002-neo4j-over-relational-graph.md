---
title: "ADR-002 — Neo4j for the corpus, not Postgres with join tables"
updated: 2026-11-15
status: accepted
---

# ADR-002 — Neo4j for the corpus

## Context

The corpus is relational in the obvious sense and graph-shaped in the sense that matters: isnad
chains, verse↔hadith links, kitab hierarchies, juristic relationships between narrations. Postgres
with `pgvector` and join tables was the alternative, and would have meant one database instead of
two.

## Decision

**Neo4j 5 Community for the corpus and its vectors.** Postgres keeps accounts, conversations and
feedback.

Verified before committing: vector indexes work on Community edition, which settles the
portability question — no enterprise licence is required to move this on-premises.

## What this gave up

- **One database.** Two stores, two backup stories, two sets of operational knowledge.
- **Raw speed.** Explicitly traded for traversal ergonomics and visualisation. The user's stated
  preference: *"I value visualization and data integrity more than the speed."*
- **SQL.** Cypher is less widely known and less tooled.
- **Mature vector tooling.** `pgvector` is further along than Neo4j's vector indexes.
- **Transactional joins with the conversation data.** The corpus and a conversation cannot be
  read in one transaction.

## Why it still holds

A variable-depth isnad traversal is a recursive CTE in SQL and a one-line pattern in Cypher. The
queries that make this product different from a vector store — "where do these two chains
converge", "everything in this kitab that qualifies this narration" — are the ones Postgres makes
awkward. And the graph being disposable removes the usual argument for consolidating stores:
there is nothing precious in it to keep consistent with Postgres.

## Related
[[knowledge-graph]] · [[adr-001-read-only-consumer]]
