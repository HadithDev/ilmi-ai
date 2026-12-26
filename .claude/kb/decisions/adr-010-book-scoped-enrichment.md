---
title: "ADR-010 — Enrichment is book-scoped, triggered by a completion event"
updated: 2026-12-17
status: trigger superseded by adr-025 (2026-12-17) — never implemented
---

# ADR-010 — Book-scoped enrichment

> **Superseded as the trigger** by [[adr-025-continuous-enrichment]]. Its revisit condition,
> "the feed becomes continuous", came true on 2026-12-17. The reconciliation half is still unbuilt.

## Context

Enrichment reads all three languages of an item at once. The existing code leaves it as a per-row
`TODO` with the right reasoning attached: firing on first sight wastes a model call that a later
language invalidates.

But Ilmi has **no way to know when a book is finished.** Ingestion is per translation, arrives over
SQS in no particular order, and a language can land months later. So there was no non-arbitrary
moment to enrich.

Ingestion is also, by instruction, **manual and one book at a time** — the operator triggers a book
from their machine and the pipeline runs in deployed Ilmi.

## Decision

Upstream emits **`book.sync_completed { source, book, languages, expectedCounts }`** when a sync run
finishes. Ilmi does two things with it:

1. **Reconcile** — compare what it received against what the producer says it sent, and report the
   difference.
2. **Trigger a book-scoped enrichment pass** over that book's items.

The book becomes the batch boundary, which manual per-book ingestion makes natural rather than
arbitrary.

## What this gives up

- **Freshness for a trickle.** A single late sign-off arriving outside a run is not enriched until
  the next pass over that book. Acceptable while ingestion is deliberately manual; it needs
  revisiting if the feed ever becomes continuous.
- **Producer simplicity.** Upstream must count what it sent and emit one more event type.
- **Statelessness.** Ilmi now needs per-book enrichment state to know what has been done.

## What it buys

The trigger, and **reconciliation for free** — the cheapest self-healing loop available, and the
only thing that would otherwise reveal a silently dropped message. Both from one event.

## Alternatives rejected

- **Per-row, eagerly.** Wastes a model call per language per item — roughly 3× the cost for the
  same result.
- **Quiescence detection** — enrich when a book stops receiving events. Fragile, and
  indistinguishable from a stalled relay.
- **A manual trigger in Ilmi.** Works, but puts a second manual step in a flow that already has
  one, and gives no reconciliation.

## Related
[[ingestion]] · [[enrichment]] · [[roadmap]]
