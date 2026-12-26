---
title: Retrieval — finding the evidence
updated: 2026-12-26
---

# Retrieval

> **Status: the agent loop and the retriever are both built and deployed; none of it is measured.**
> The loop (router, search plan, reading, history, depth budgets, quotation check) lives in
> `packages/core/src/agent/`; the retriever in `packages/core/src/retrieval/`. "The retriever, as
> built" is what runs; "The shape" further down is the longer-term target and still includes parts
> that are **not built**. No gold-set score exists (B1 in [[roadmap]]).

## The agent loop

Why it is shaped this way: [[adr-017-route-before-retrieving]] (the routes) and
[[adr-028-plan-search-read]] (the search). Models named below are the live
ones from `infra/ecs/models.json` ([[adr-019-glm-writer-and-models-in-repo]]); any step falls back
once to its own open fallback model on an error other than HTTP 402
([[adr-027-open-models-only]]). No Claude model is used anywhere. See "Models per step" below.

```
message + last 6 turns loaded (router, planner and writer each read the last 4, clipped)
  ├─ router  (`route`: GLM 5.3 Flash)          → route, standalone question, depth, reason
  └─ planner (`plan`: DeepSeek V4.1 Flash)     → what to look for, phrasings, exact words (used only if route = evidence)

route = chat      `quick` (GLM 5.3 Flash), live library description. No search.
route = general   the writer (`generation`: GLM 5.4) under GENERAL_RULES. No search. Labelled as not from verified sources.
route = evidence  search by meaning + by word + by reference, all at once
                  → merge by rank → reranker (Qwen3 Reranker 8B) reads up to 60 against the question
                  → reader (`reflection`: DeepSeek V4.1 Flash) checks the top 12 (20 detailed), accepts some
                  → short of an answer? its new searches + hadith beside the accepted ones, same again
                  → write (`generation`: GLM 5.4) from the accepted ones only
                  → quote check (rewrite: DeepSeek V4 Pro) → validate citations
                  nothing accepted → no citations, short no-evidence reply
```

- **Every step is reported as it runs** — route (with the router's own `reason`), the plan (also kind
  `route`), search (what was searched for), judge (which hadith answer, and its sentence), expand
  (a second search), write, quotation check —
  each with the model that really served it, as `step` SSE events and in `AskResponse.trail`,
  stored in `messages.trail`. Built from outcomes in `agent.ts` and `evidence.ts`, never from a stage list; no raw
  reasoning is shown. See [[adr-020-live-work-trail]]; the titles are worded for readers,
  [[adr-025-step-titles-for-readers]].
- **The router fails toward `evidence`** on any error or unparseable reply. It is unmeasured
  ([[known-issues]]).
- **Depth** (`concise` default, `detailed`; request field, router may change it per message):

  | | narrations | max output tokens | reasoning | extra search |
  |---|---|---|---|---|
  | concise | up to 5 | 1,500 | none | one round, only if something is missing |
  | detailed | up to 10 | 6,000 | medium | up to `RETRIEVAL_ROUNDS` (0 means 2) |

- **Only accepted hadith are used.** With two or more that answer directly, a concise answer uses
  those alone; otherwise related ones fill in. If the reader's reply cannot be read, the closest are
  used and the answer is called partial, never sufficient.
- **A second look never takes away.** Its "none" is about the new hadith; what was already accepted
  stays, as a partial answer.
- **A second look is aimed.** The reader says what is missing and what to search for. A search already
  tried is not repeated, and a hadith already read is not read again.
- **`max_tokens` is per depth.** It was a flat 16,000, and OpenRouter reserves credit for the whole
  cap before generating, so on 2026-12-12 a greeting failed with HTTP 402 ("requested up to 16000
  tokens, but can only afford 2523"). `JOB_CONFIG.generation` is now a 6,000 ceiling.
- **History** (`conversations/history.ts`): last 6 turns loaded, router reads 4, writer reads 4,
  clipped. It resolves "it" in a follow-up and is labelled context, never a source.
- Qur'an and tafsir are still not searched ([[known-issues]]).

## The library search, as built

`createLibrary` in `retrieval/library.ts`. One round:

1. **By meaning.** The question and each phrasing are embedded in one call (`bge-m3`, 1024-dim) and
   searched in four Qdrant collections, one per kind (`question`, `scenario`, `matn`, `summary`), 20
   candidates each. Separate collections, not a filter, because a filtered search measured 24% recall
   (see the silent-failure traps in `CLAUDE.md`; [[adr-012-retire-the-graph]]). Kinds fuse by
   reciprocal rank, K = 60, weighted `question` 1.0, `scenario` 0.9, `matn` 0.7, `summary` 0.5
   (`retrieval/fuse.ts`): an **informed guess, not tuned**.
2. **By word.** Postgres full text (`searchWords`, migration 0011) over **every** narration, enriched
   or not, 25 per entry. All words of an entry must appear. English is stemmed, matched by word
   beginning and folded for "-our"/"-or"; Arabic is stripped of vowel marks and stemmed; Urdu matches
   whole words. The query must repeat the index expression `ilmi_tsv(matn, language)` exactly.
3. **By reference.** "Bukhari 6014", "بخاری ٦٠١٤", read by rule (`referencesIn`). These lead the list.
4. **By place**, in a second round only: up to 12 narrations within three of an accepted one, in the
   same chapter (`narrationsBeside`).
5. **Gate** on grade (`RETRIEVAL_GRADE_FILTER`), tier `sovereign` and rung: on the vector payload for
   meaning, in SQL for the rest. `gradeAssessed` is deliberately **not** gated (almost the whole
   corpus would vanish); it travels on the citation instead.
6. **Merge** all lists by reciprocal rank, hydrate the top 60 from Postgres in one query.
7. **Rerank once** against the question, on the narration's own text in the question's language (else
   English). `qwen/qwen3-reranker-8b`, open-weight, $0.20 per M; `RERANK_MODEL` overrides
   ([[adr-027-open-models-only]]). The code default is `RERANK_PROVIDER=none`; the server template
   sets `openrouter`. Deploys copy the live task definition, so that is authoritative. A failed rerank
   is logged and keeps the merged order. Nothing thresholds on the scores. Unmeasured, and Urdu
   unvalidated.

One way of searching may fail and the rest still answer; if meaning and words all fail, the error
surfaces rather than reading as "no hadith on this".

`createRetriever` (`retrieval/retriever.ts`) is the older single search. Nothing answers from it now:
it is the baseline for `ops/search-eval.ts` and the port the eval harness measures.

**Not built:** Qur'an and tafsir vectors, a table of parallel narrations (so one hadith in three
collections can fill three places), BM25 weighting. Qdrant held **600,818 points** at 2026-12-12.

## Models per step

Why: [[adr-018-open-models-per-job]] (per-job models), [[adr-019-glm-writer-and-models-in-repo]]
(the writer) and [[adr-027-open-models-only]] (open models only). Each job has a default and a
fallback in `JOB_CONFIG` (`packages/core/src/llm/models.ts`), both open-weight and from different
vendors. **What is live is `infra/ecs/models.json`**, applied to the `ilmi-server` task definition at
every deploy; it wins over the defaults, and today equals them. The table is a copy and can lag.

| Job | Default (and live, for the five in `models.json`) | Fallback | Env override | What it does |
|---|---|---|---|---|
| `route` | `z-ai/glm-5.3-flash` | `deepseek/deepseek-v4.1-flash` | `MODEL_ROUTE` | Picks chat / general / evidence, makes a follow-up stand alone, sets depth. Structured output |
| `quick` | `z-ai/glm-5.3-flash` | `deepseek/deepseek-v4.1-flash` | `MODEL_QUICK` | Small-talk replies and the short no-evidence reply |
| `plan` | `deepseek/deepseek-v4.1-flash` | `z-ai/glm-5.3-flash` | `MODEL_PLAN` | Writes the first searches: phrasings and exact words. Structured output |
| `reflection` | `deepseek/deepseek-v4.1-flash` | `z-ai/glm-5.3-flash` | `MODEL_REFLECTION` | Reads each hadith found, says which answer, and what to search next. Structured output |
| `generation` | `z-ai/glm-5.4` | `deepseek/deepseek-v4-pro` | `MODEL_GENERATION` | The answer writer, evidence and general; the fallback also repairs misquotes and stray words |
| `enrichment` | `deepseek/deepseek-v4.1-flash` | `z-ai/glm-5.3-flash` | none | The `apps/enrich` worker. On hold; untested on the schema ([[enrichment]]) |
| `query_transform` | `z-ai/glm-5.3-flash` | `deepseek/deepseek-v4.1-flash` | none | Not built |

Embeddings are `baai/bge-m3`; the reranker is above.

- An empty string in `models.json` removes the variable and puts that step back on its default.
- A model that fails (any error except HTTP 402) is retried once on the job's fallback and logged as
  a warning, "model failed, using fallback". Streams fall back only before the first byte.
- **Planning and reading do not think.** Measured 2026-12-26: as accurate as low effort, 3.2 s against
  17.5 s for the two (medians), a third of the cost. Numbers:
  `eval/reports/2026-12-26-search-comparison.md`.
- `reasoning` is sent on every call, because open models otherwise think at high or max effort. Asked
  for none, a model that cannot stop (GLM 5.4, GLM 5.3 Flash) gets low effort and 2,000 extra tokens.
  Asking GLM for none is refused outright, which put Opus behind every concise answer until
  2026-12-26. `provider: {require_parameters: true}` is sent with a schema.
- **`generation` and `quick` run at temperature 0.3**; the other jobs send none, which means 1. At 1
  GLM put foreign words into Urdu and Arabic answers ([[adr-030-clean-urdu-and-arabic]]).
- The quotation check ([[guardrails]]) runs on every evidence answer, the stray-word check on all.
- The writer was compared honestly on 2026-12-26: GLM 5.4 costs half of Kimi K3.1 Pro, is faster, and
  Kimi wrote its private notes into answers ([[adr-029-deepseek-backs-the-writer]]). A whole answer
  took 5.7 s and $0.005 on average. The 2026-12-12 comparison is invalid for GLM. Reports: `eval/reports/`.
- DeepSeek V4.1 Flash 1214 was tried for planning and reading, no better. Kimi K3.2 Flash and Mistral 5
  Flash are untried.
- **Comparing models** is a manual workflow, `.github/workflows/compare-models.yml` running
  `apps/server/src/ops/compare-models.ts`, started by `workflow_dispatch` or by a merge to `main`
  that changes `.github/compare-request.json`. How to run it: [[runbooks]].

Retrieval determines answer quality. Generation cannot recover from evidence that was never
retrieved, which is why the eval harness measures **this interface directly** rather than going
through HTTP.

## The shape

> The original target, kept for direction; what runs is above ([[adr-028-plan-search-read]]). Still
> not built from it: `REFERENCES_VERSE` and juristic edges, HyDE. The search plan does the job
> `query_transform` was meant for.

Search finds an entry point into the graph; traversal gathers what connects to it. Neither alone
is enough — a user's phrasing often shares no vocabulary with the text that resolves their
question, so similarity ranks it low and only an edge reaches it.

```
question
  → query_transform        step-back + HyDE (cheap model) — replaced by the search plan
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
