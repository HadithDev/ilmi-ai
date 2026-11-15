---
title: "ADR-006 — A source registry, not a literal"
updated: 2026-11-15
status: accepted — not yet implemented (roadmap A1)
---

# ADR-006 — A source registry, not a literal

## Context

Both ingestion contracts declare `sourceSystem: z.literal("hadith-translation")`. That was right
when one source existed. **A book from Shamela, OpenITI or a typed-up edition cannot validate
against it at all** — so the books phase is a contract change, not an addition.

Sources also differ in ways a single literal hides: hadith arrive human-reviewed through a
multi-stage pipeline; a bulk book import arrives unreviewed; tafsir arrived unreviewed and nobody
noticed until it was audited.

## Decision

Replace the literal with a **registry of sources**, each declaring its own identity, provenance and
default review state. Every ingested item names its source; the source says what that implies.

## What this gives up

- **A compile-time guarantee** that only one system can publish. The literal made a foreign payload
  impossible; an enum makes it merely invalid.
- **Simplicity.** One more concept, and every writer must carry the source through.
- **A breaking change at the boundary.** The upstream repository validates against these schemas,
  so this must be versioned deliberately and coordinated.

## Why now rather than at the books phase

Changing a literal to an enum while one source exists is a small, contained edit. Doing it once
four corpora depend on the shape means touching every writer, every projection and the upstream
producer simultaneously. The cost curve is the whole argument.

## Alternatives rejected

- **Leave it and add a second literal per corpus.** Multiplies the union and still cannot express a
  source's review posture.
- **Drop the field.** Loses the one thing that makes "sovereign" mean anything specific.

## Related
[[ingestion]] · [[adr-001-read-only-consumer]] · [[roadmap]]
