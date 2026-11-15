---
title: "ADR-007 — Citation is a union, and admits what it does not know"
updated: 2026-11-15
status: accepted — not yet implemented (roadmap A2)
---

# ADR-007 — Citation is a union

## Context

`Citation` in `packages/contracts/src/ask.ts` is `{ hadithId, reference, collection, grade, … }`.
Hadith only.

The graph holds **6,236 verses and 93,153 tafsir sections that therefore cannot reach a reader**.
The worked example that exposed it: *"what should I be doing as a qawwam with my wife"* is a
question about Qur'an 4:34 and its commentary. The graph answers it in a single Cypher query. The
answer contract cannot carry the result.

Separately, `Citation` has no field for `gradeAssessed` or the verification level — so a UI would
render a bare `sahih`, the strongest word in the vocabulary, on evidence nobody graded.

## Decision

Make `Citation` a **discriminated union** over `hadith` · `verse` · `tafsir` · `passage`, each
carrying what identifies it (`verseKey`, `sectionId` + edition, book + page). Add `gradeAssessed`
and `verification` to the hadith variant.

## What this gives up

- **A single flat shape** that every renderer could treat identically. Source cards become a switch.
- **Churn in six UI files** plus the server route.
- **The option of pretending a grade is a finding.** Deliberately — an answer that cannot say
  "grading not independently assessed" will say `sahih` instead, which is worse than saying nothing.

## Why now

No upstream consumer (`ask.ts` is Ilmi-internal — only `ingestion.ts` and `scripture.ts` cross the
boundary), and no retrieval or agent built on the narrow shape yet. Today it is a type change.
After Phase B it is a rewrite of retrieval, the agent, the streaming protocol and the UI.

## Related
[[guardrails]] · [[retrieval]] · [[roadmap]]
