---
title: "ADR-023 — Enrichment runs continuously, polling for invalidated narrations"
updated: 2026-12-17
status: accepted
supersedes: the trigger in adr-010 (book-scoped enrichment)
---

# ADR-023 — Continuous enrichment

## Context

[[adr-010-book-scoped-enrichment]] made the book the batch boundary and a `book.sync_completed`
event the trigger. Its own "what this gives up" named the condition for revisiting it: *freshness
for a trickle … needs revisiting if the feed ever becomes continuous.*

The feed is now continuous by the owner's instruction (2026-12-17): corrections made in Hadith
Translation must reach Ilmi without anyone pressing anything. Every correction already arrives as a
newer version, and `corpus/upsert.ts` clears the narration's `enrichment_version` when it applies
one, so the work queue was always correct. Nothing was reading it. The event was never built (A5),
no `ilmi-enrich` service existed, and enrichment only ran when somebody started a one-off task.

What that cost, measured 2026-12-10: Abu Dawood had 3 of 5,117 narrations enriched, Tirmidhi 8 of
3,897, and Nasai 3,916 of 5,666. A narration that is not enriched has no vectors and can't be cited.
A corrected narration keeps its old vectors, which are still good matches for wording that no longer
exists.

## Decision

`apps/enrich` gains a loop mode. With `ENRICH_LOOP_SECONDS` set, it makes a pass, sleeps, and
makes another, indefinitely. It runs as the ECS service `ilmi-enrich`, one task.

A narration is enriched only once none of its languages has changed for `ENRICH_SETTLE_SECONDS`
(600 by default in loop mode). A correction usually lands as two or three translation events
seconds apart. Enrichment reads every language at once, so working on the first event would pay for
a model call that the next one throws away. Waiting until the narration has been quiet is what ADR-010
was protecting against with the book boundary, done per narration instead.

Without `ENRICH_LOOP_SECONDS`, the worker behaves as before: one pass, then exit. Loop mode refuses
`ENRICH_FORCE` and `ENRICH_LIMIT`, because each combination makes a loop expensive or pointless.

## What this gives up

- **Reconciliation.** ADR-010's event would also have reported what Ilmi did *not* receive. Polling
  only sees what arrived. Upstream's `IlmiSyncState` ledger, checked against Ilmi's
  `hadith_translations`, has to do that job, and it has to be run deliberately.
- **A clear moment when a book is done.** "Enriched" is now a level that keeps catching up, not an
  event that happens once.
- **Up to ten minutes of freshness.** A corrected narration keeps its old vectors until it has been
  quiet for the settle window and the next pass runs.
- **An idle cost.** An empty pass is one grouped query every `ENRICH_LOOP_SECONDS`.
- **Spending control.** Nobody presses a button before money is spent on enrichment. Whatever
  upstream sends gets enriched. A bulk re-sync upstream is therefore also a bulk enrichment bill,
  and that needs to be said before one is started.

## Revisit when

The corpus grows past what a polling query handles comfortably, or books arrive in bulk and
per-book cost control matters again. At that point the `book.sync_completed` event becomes worth
building, for reconciliation if not for triggering.

## Related
[[adr-010-book-scoped-enrichment]] · [[enrichment]] · [[ingestion]]
