---
title: Retrieval — finding the evidence
updated: 2026-12-12
---

# Retrieval

> **Status: the agent loop below is built; the retrieval beneath it is partial.** The loop (router,
> query rewriting, history, depth budgets) lives in `packages/core/src/agent/`. The design in "The
> shape" is the target; what runs today is "The agent loop". None of it is measured against a gold
> set yet (B1 in [[roadmap]]).

## The agent loop

Why it is shaped this way: [[adr-017-route-before-retrieving]].

```
message + last 6 turns
  ├─ router (Haiku, job `route`)  → route, standalone question, up to 3 phrasings, depth
  └─ raw question searched speculatively, in parallel (used only if route = evidence)

route = chat      Haiku (`quick`), live library description. No search, no judge.
route = general   Opus under GENERAL_RULES. No search. Labelled as not from verified sources.
route = evidence  search standalone question + up to 3 phrasings in parallel
                  → merge round-robin (scores from different queries are not comparable)
                  → judge sufficiency → write → validate citations
                  sufficiency `none` → citations dropped, short no-evidence reply
```

- **The router fails toward `evidence`** on any error or unparseable reply. It is unmeasured
  ([[known-issues]]).
- **Depth** (`concise` default, `detailed`; request field, router may change it per message):

  | | narrations | max output tokens | reasoning | extra search |
  |---|---|---|---|---|
  | concise | 5 | 1,500 | none | never |
  | detailed | 10 | 6,000 | medium | gap-driven rounds + kitab/narrator traversal (`createEvidenceExpander`, `retrieval/agentic.ts`) |

- **`RETRIEVAL_ROUNDS`** is the number of extra rounds a **detailed** answer gets; `0` means the
  default of 1. It used to mean "extra rounds for every answer, 0 = single shot", and the live task
  template still sets 2. Concise never takes extra rounds whatever it says.
- **`max_tokens` is per depth.** It was a flat 16,000, and OpenRouter reserves credit for the whole
  cap before generating, so on 2026-12-12 a greeting failed with HTTP 402 ("requested up to 16000
  tokens, but can only afford 2523"). `JOB_CONFIG.generation` is now a 6,000 ceiling.
- **History** (`conversations/history.ts`): last 6 turns loaded, router reads 4, writer reads 4,
  clipped. It resolves "it" in a follow-up and is labelled context, never a source.
- Traversal in the detailed path is built on the narrations table, not a graph ([[adr-012-retire-the-graph]]).
  Qur'an and tafsir are still not searched ([[known-issues]]).

Retrieval determines answer quality. Generation cannot recover from evidence that was never
retrieved, which is why the eval harness measures **this interface directly** rather than going
through HTTP.

## The shape

Search finds an entry point into the graph; traversal gathers what connects to it. Neither alone
is enough — a user's phrasing often shares no vocabulary with the text that resolves their
question, so similarity ranks it low and only an edge reaches it.

```
question
  → query_transform        step-back + HyDE (cheap model) — not built; the router's rewrites stand in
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
