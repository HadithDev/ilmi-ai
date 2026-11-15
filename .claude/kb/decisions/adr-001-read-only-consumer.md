---
title: "ADR-001 — Ilmi authors no religious content"
updated: 2026-11-15
status: accepted
---

# ADR-001 — Ilmi authors no religious content

## Context

Ilmi needs a corpus of verified Islamic texts. The Hadith Translation system already has one, plus
a multi-stage human verification pipeline and the people who run it. The question was whether Ilmi
should hold its own editable copy with its own review tooling.

## Decision

**Ilmi consumes and derives; it does not author.** Every text came from somewhere else and the
graph records where. All scholarly review — including juristic relationships between narrations —
happens at the source.

Corollary: **the datastore is disposable.** Everything is rebuildable by replaying the sources.
Disaster recovery is a replay; a schema change is a rebuild; improving enrichment is a
re-derivation.

> Originally stated as "read-only with respect to hadith data, consuming from the Hadith
> Translation system". Reworded 2026-11-15 — that phrasing stops being true once a corpus arrives
> from anywhere else, and books will. The principle above survives many sources.

## What this gave up

- **A scholar console in Ilmi.** No reviewing, correcting or grading here. A wrong translation must
  be fixed upstream and re-published, which is slower and involves another team.
- **Any corpus improvement Ilmi could make cheaply.** Spotting a typo means filing it, not fixing
  it.
- **Latency on corrections.** A correction reaches readers only as fast as the upstream sign-off
  and the relay.
- **Independence.** If the upstream system stalls, Ilmi's corpus stalls with it.

## What it bought

One place where religious content is decided, by the people qualified to decide it. Every
derivation marked as derived and discardable. And a rebuild path that makes the hardest class of
bug — corrupted derived state — recoverable by replay rather than by archaeology.

## Related
[[adr-005-epistemic-typing]] · [[adr-006-source-registry]] · [[ingestion]]
