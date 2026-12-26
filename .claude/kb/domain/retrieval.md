---
title: Retrieval — finding the evidence
updated: 2026-12-26
---

# Retrieval

> **Status: the agent loop and the retriever are both built and deployed; none of it is measured.**
> The loop (router, query rewriting, history, depth budgets, quotation check) lives in
> `packages/core/src/agent/`; the retriever in `packages/core/src/retrieval/`. "The retriever, as
> built" is what runs; "The shape" further down is the longer-term target and still includes parts
> that are **not built**. No gold-set score exists (B1 in [[roadmap]]).

## The agent loop

Why it is shaped this way: [[adr-017-route-before-retrieving]]. Models named below are the live
ones from `infra/ecs/models.json` ([[adr-019-glm-writer-and-models-in-repo]]); any step falls back
once to its own open fallback model on an error other than HTTP 402
([[adr-027-open-models-only]]). No Claude model is used anywhere. See "Models per step" below.

```
message + last 6 turns loaded (router and writer each read the last 4, clipped)
  ├─ router (job `route`: GLM 5.3 Flash)  → route, standalone question, up to 3 phrasings, depth, reason
  └─ raw question searched speculatively, in parallel (used only if route = evidence)

route = chat      `quick` (GLM 5.3 Flash), live library description. No search, no judge.
route = general   the writer (`generation`: GLM 5.4) under GENERAL_RULES. No search. Labelled as not from verified sources.
route = evidence  search standalone question + up to 3 phrasings in parallel
                  → merge round-robin (scores from different queries are not comparable)
                  → judge sufficiency (`reflection`: DeepSeek V4.1 Flash)
                  → write (`generation`: GLM 5.4) → quote check (rewrite: Kimi K3.1 Pro) → validate citations
                  sufficiency `none` → citations dropped, short no-evidence reply
```

- **Every step is reported as it runs** — route (with the router's own `reason`), search
  (phrasings and references), expand, judge (verdict and its sentence), write, quotation check —
  each with the model that really served it, as `step` SSE events and in `AskResponse.trail`,
  stored in `messages.trail`. Built from outcomes in `agent.ts`, never from a stage list; no raw
  reasoning is shown. See [[adr-020-live-work-trail]]; the titles are worded for readers,
  [[adr-025-step-titles-for-readers]].
- **The router fails toward `evidence`** on any error or unparseable reply. It is unmeasured
  ([[known-issues]]).
- **Depth** (`concise` default, `detailed`; request field, router may change it per message):

  | | narrations | max output tokens | reasoning | extra search |
  |---|---|---|---|---|
  | concise | 5 | 1,500 | none | never |
  | detailed | 10 | 6,000 | medium | gap-driven rounds + kitab/narrator traversal (`createEvidenceExpander`, `retrieval/agentic.ts`) |

- **Second look on `partial`.** A **concise** evidence answer the judge calls `partial` gets one
  planned extra search (the search planner, no kitab/narrator traversal) and is judged again if the
  search found any hadith not already held. Not on `none`: there the first search found nothing
  relevant and a second is unlikely to. Detailed answers already take gap-driven rounds.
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

## The retriever, as built

`createRetriever` in `retrieval/retriever.ts`. One call per phrasing the agent searches:

1. **Embed once** (`bge-m3`, 1024-dim) and reuse the vector for all four kinds.
2. **Search four Qdrant collections in parallel**, one per kind (`question`, `scenario`, `matn`,
   `summary`), 20 candidates each. Separate collections, not a filter, because a filtered search
   measured 24% recall (see the silent-failure traps in `CLAUDE.md`; [[adr-012-retire-the-graph]] records the one-collection-per-kind decision).
3. **Fuse with reciprocal-rank fusion**, K = 60, weighted per kind: `question` 1.0, `scenario` 0.9,
   `matn` 0.7, `summary` 0.5 (`retrieval/fuse.ts`). These weights are an **informed guess, not
   tuned** — the gold set should settle them.
4. **Gate on the vector payload**, before anything is hydrated or reranked: grade in
   `RETRIEVAL_GRADE_FILTER`, path tier `sovereign`, rung citable. Top 20 survivors go on.
   `gradeAssessed` is deliberately **not** gated (almost the whole corpus would vanish); it travels
   on the citation instead.
5. **Hydrate from Postgres** in one query. A vector whose narration is absent, or has no text in
   any language, is dropped.
6. **Rerank.** The code default is `RERANK_PROVIDER=none`, but the server task template
   (`infra/ecs/ilmi-server.json`) sets `openrouter`, so production should rerank (inferred from the template, not read live) with
   `qwen/qwen3-reranker-8b` (open-weight, $0.20 per M, about $0.0016 a query at 20 candidates;
   `RERANK_MODEL` overrides, and `cohere/rerank-5-fast` there reverts to the previous one,
   [[adr-027-open-models-only]]). Nothing thresholds on the scores; they only order. Quality against
   Cohere is unmeasured. Deploys copy the live task definition, so it,
   not the template, is authoritative. A failed rerank keeps the
   fused order; unscored candidates stay behind scored ones. Urdu reranking is unvalidated.
7. **Take the top `limit`** (5 concise, 10 detailed).

Not built in the retriever: **no traversal** (it returns no steps itself; the detailed path adds
kitab and narrator hops through the expander), and **no Qur'an or tafsir** vectors. Qdrant held
**600,818 points** across the four collections at 2026-12-12.

## Models per step

Why: [[adr-018-open-models-per-job]] (per-job models), [[adr-019-glm-writer-and-models-in-repo]]
(the writer) and [[adr-027-open-models-only]] (open models only). Each job has a default and a
fallback in `JOB_CONFIG` (`packages/core/src/llm/models.ts`), both open-weight and from different
vendors. **What is live is `infra/ecs/models.json`**, applied to the `ilmi-server` task definition at
every deploy; it wins over the defaults, and today equals them. The table is a copy and can lag.

| Job | Default (and live, for the four in `models.json`) | Fallback | Env override | What it does |
|---|---|---|---|---|
| `route` | `z-ai/glm-5.3-flash` | `deepseek/deepseek-v4.1-flash` | `MODEL_ROUTE` | Picks chat / general / evidence, rewrites the question, sets depth. Structured output |
| `quick` | `z-ai/glm-5.3-flash` | `deepseek/deepseek-v4.1-flash` | `MODEL_QUICK` | Small-talk replies and the short no-evidence reply |
| `reflection` | `deepseek/deepseek-v4.1-flash` | `z-ai/glm-5.3-flash` | `MODEL_REFLECTION` | The sufficiency judge and the search planner |
| `generation` | `z-ai/glm-5.4` | `moonshotai/kimi-k3.1-pro` | `MODEL_GENERATION` | The answer writer, evidence and general; the fallback also does the quote-check rewrite |
| `enrichment` | `deepseek/deepseek-v4.1-flash` | `z-ai/glm-5.3-flash` | none | The `apps/enrich` worker. On hold; untested on the schema ([[enrichment]]) |
| `query_transform` | `z-ai/glm-5.3-flash` | `deepseek/deepseek-v4.1-flash` | none | Not built |

Embeddings are `baai/bge-m3`; the reranker is above.

- An empty string in `models.json` removes the variable and puts that step back on its default.
- A model that fails (any error except HTTP 402) is retried once on the job's fallback and logged as
  a warning, "model failed, using fallback". Streams fall back only before the first byte.
- `reasoning` is sent on every call, because open models otherwise think at high or max effort. Asked
  for none, a model that cannot stop (GLM 5.4, GLM 5.3 Flash) gets low effort and 2,000 extra tokens.
  Asking GLM for none is refused outright, which put Opus behind every concise answer until
  2026-12-26. `provider: {require_parameters: true}` is sent with a schema.
- The quotation check ([[guardrails]]) runs on every evidence answer.
- The one comparison (30 questions, read by hand) is **invalid for GLM 5.4**: Opus wrote 19 of its 23
  answers ([[adr-027-open-models-only]]). The fallbacks and the new reranker are unmeasured
  ([[known-issues]]). Report: `eval/reports/2026-12-12-model-comparison.md`.
- A comparison of newer models (Kimi K3.2 Flash, DeepSeek V4.1 Flash 1214, Mistral 5 Flash) against
  the live setup is **planned**, not run ([[adr-027-open-models-only]]).
- **Comparing models** is a manual workflow, `.github/workflows/compare-models.yml` running
  `apps/server/src/ops/compare-models.ts`, started by `workflow_dispatch` or by a merge to `main`
  that changes `.github/compare-request.json`. How to run it: [[runbooks]].

Retrieval determines answer quality. Generation cannot recover from evidence that was never
retrieved, which is why the eval harness measures **this interface directly** rather than going
through HTTP.

## The shape

> Target design, kept for direction. It differs from what runs: `query_transform` is not built (the
> router's phrasings stand in), full-text search is not part of the retriever, the reflection loop
> is the judge plus at most one extra round for concise answers and the expander's rounds for
> detailed ones, and the "traverse" step exists only in the detailed path.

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
