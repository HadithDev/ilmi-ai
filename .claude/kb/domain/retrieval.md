---
title: Retrieval — finding the evidence
updated: 2026-11-15
---

# Retrieval

> **Status: a port and a throwing stub.** `packages/core/src/retrieval/retriever.ts` has the
> interface; there is no implementation. Phase B2 in [[roadmap]].

Retrieval determines answer quality. Generation cannot recover from evidence that was never
retrieved, which is why the eval harness measures **this interface directly** rather than going
through HTTP.

## The shape

Search finds an entry point into the graph; traversal gathers what connects to it. Neither alone
is enough — a user's phrasing often shares no vocabulary with the text that resolves their
question, so similarity ranks it low and only an edge reaches it.

```
question
  → query_transform        step-back + HyDE (cheap model)
  → embed ONCE             bge-m3, 1024-dim
  → search four ways in parallel
       embedding_question   ← usually the strongest for a real question
       embedding_scenario   ← strongest for a described situation
       embedding_matn       ← strongest for a direct quote or a known wording
       full-text + kitab    ← works today; literal references, rare terms, topic
  → reciprocal-rank fusion, weighted by kind
  → traverse: kitab siblings · REFERENCES_VERSE · scholar-signed juristic edges
  → tier gate + grade filter
  → reflection: is this enough?  ──loop, max 3 rounds──┐
  → generate, then validate citations                  │
                          ▲──────────────────────────── ┘
```

The query is embedded **once** and searched against each kind's index; weighting is per kind
because a hit on a generated question is stronger evidence of intent than a hit on a summary.

## The two gates

Both mechanical, neither a prompt instruction — a prompt is a request and these need to be
guarantees.

**Tier gate.** Path tier = the minimum over every node *and* edge traversed. One fed hop makes the
whole chain uncitable. Checking only the endpoints catches nothing, which is the entire point:
a derived edge joining two sovereign texts produces an impeccable-looking citation over invented
reasoning.

**Citation validator.** An answer naming an id absent from the retrieved set is rejected and
retried. Cheap, and the single highest-value guard against the documented failure of citing works
that do not exist.

## Grade filter

`RETRIEVAL_GRADE_FILTER = ["sahih"]`, applied at query time even though ingestion already filtered.
The duplication is deliberate.

⚠️ **It currently excludes nothing.** Every node is `grade: 'sahih'` with `gradeAssessed: false`,
because upstream's grade column is an importer default. The gate is real; what it rests on is not.
A citation can now say so: `gradeAssessed` is required on the hadith variant and the UI renders
"grading not assessed" in place of a bare grade. The underlying gap — that nothing has graded the
corpus — remains. See [[known-issues]].

## Modes drive depth, not just prose length

| Mode | Retrieval | Prose |
|---|---|---|
| `cite` | shallow — the most on-point narrations | minimal |
| `explain` | moderate | synthesised, tightly cited |
| `context` | decomposes the question, traverses further | full religious context |

## Related

[[enrichment]] · [[knowledge-graph]] · [[guardrails]] · [[evaluation]]
