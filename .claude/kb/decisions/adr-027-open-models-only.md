---
title: "ADR-027: Open models only, with no Claude as default, fallback or baseline"
updated: 2026-12-26
status: accepted · writer's fallback superseded by ADR-029
---

# ADR-027 — Open models only

Decided 2026-12-26 by the owner: make sure no Claude model is used, use open models throughout Ilmi,
and use what is best for each task, because Claude was causing a lot of cost on OpenRouter.

**Supersedes the "Claude stays as the fallback" part of [[adr-018-open-models-per-job]] and
[[adr-019-glm-writer-and-models-in-repo]].** The rest of both stands: a model per job, the choice in
`infra/ecs/models.json`, GLM 5.4 as the writer. It also ends the direct Anthropic path behind the
`LLM_PROVIDER` switch of [[adr-008-provider-port]].

## Context

The four production steps were meant to run open models (ADR-019). They did not:

**Opus 5.5 wrote every concise answer from 2026-12-13 to 2026-12-26.** GLM 5.4 cannot turn reasoning
off, and the agent asked it to on every concise answer, which is the default length. OpenRouter
refused with HTTP 400 "Reasoning is mandatory for this endpoint and cannot be disabled", and the
fallback, Opus, wrote the answer. Found on 2026-12-26 from the comparison log (run 2: 19 of 19
concise answers) and confirmed by a live work trail showing `claude-opus-5.5` as the writer. The live
share follows from the code and that one trail; it was not counted across live traffic.

The router had a related fault. GLM 5.3 Flash also always reasons, by default at maximum effort, and
spent the router's 400-token cap before writing any JSON. The empty reply read as "could not
classify", so the reader's own sentence was searched word for word (7 of 30 empty in run 3).

**The comparison behind ADR-019 was therefore wrong about GLM.** The tool recorded the configured
model, not the one that served. Of the 23 answers read as GLM's, 19 were written by Opus and priced
at GLM's rate. DeepSeek V4 Pro and Kimi K3.1 Pro were not affected.

Claude was called or callable:

- as the fallback for every job when the open model errored (Haiku 4.5, or Opus 5.5 for the writer);
- for the quote-check rewrite (`preferDefault`, so Opus 5.5);
- as the code default for enrichment and `query_transform` (Haiku 4.5);
- as the baseline of every `compare-models` run (about $1 of Claude per run);
- through the unused `LLM_PROVIDER=anthropic` path and its `@anthropic-ai/sdk` dependency.

Prices per million tokens in/out, OpenRouter catalogue 2026-12-26: `z-ai/glm-5.4` $1.40/$4.40,
`moonshotai/kimi-k3.1-pro` $0.30/$8.00, `z-ai/glm-5.3-flash` $0.075/$0.25,
`deepseek/deepseek-v4.1-flash` $0.05/$0.24.

## Decision

1. **Every default and every fallback in `JOB_CONFIG` is an open model**, the fallback from another
   vendor than the default:

   | Job | Default | Fallback |
   |---|---|---|
   | `route`, `quick`, `query_transform` | `z-ai/glm-5.3-flash` | `deepseek/deepseek-v4.1-flash` |
   | `reflection`, `enrichment` | `deepseek/deepseek-v4.1-flash` | `z-ai/glm-5.3-flash` |
   | `generation` | `z-ai/glm-5.4` | `moonshotai/kimi-k3.1-pro` |

   `infra/ecs/models.json` is unchanged (it equals the new defaults) and still wins in production.
2. **The quote-check rewrite uses the writer's fallback** (`useFallback`), on the reasoning that the
   model that invented a quotation is the least likely to fix it. The reasoning is not measured.
3. **Reasoning is always stated, per model.** `JOB_CONFIG.effort` is explicit for every job. A model
   that cannot stop reasoning (`REASONING_MANDATORY`, or learned from the 400) gets low effort plus
   2,000 tokens of headroom, instead of a refusal. An empty reply counts as a failure. Structured
   output still requires `require_parameters`; HTTP 402 is still not retried. The two attempts are
   always two different models, whatever the overrides say.
4. **OpenRouter is the only provider.** The Anthropic adapter, `ANTHROPIC_API_KEY` and the SDK
   dependency are removed. `LLM_PROVIDER` accepts only `openrouter` and refuses to boot on
   `anthropic`.
5. **`compare-models` uses the live models as its baseline** (the task's `MODEL_*` env), with the
   candidates layered on top, so a run spends nothing on Claude. It records the model that served and
   the billed cost, and marks fallbacks. `list` shows open families only.
6. **The reranker default is `qwen/qwen3-reranker-8b`** (open-weight, $0.20 per M, about $0.0016 a
   query at 20 candidates), replacing `cohere/rerank-5-fast` (closed, $0.02 per M). `RERANK_MODEL`
   reverts it. Nothing thresholds on rerank scores today.

Embeddings were already open (`baai/bge-m3`).

## Consequences

Given up:

- **A strong fallback from a proven family, with strict JSON verified.** Strict structured output had
  been seen working on Claude Haiku through OpenRouter. On the open fallbacks it is only requested
  through `require_parameters`, and has not been tested as a fallback.
- **Claude's careful phrasing on the quote-check rewrite.** The rewrite now goes to Kimi K3.1 Pro,
  which in the 2026-12-12 comparison opened with "Yes" or "No" in 5 of 18 evidence answers (GLM 1,
  Opus 1) and was rejected as the writer on style.
- **Cohere's reranker, which listed Arabic and Urdu support explicitly.** The new one costs ten
  times as much per token, and its quality on our corpus is unmeasured.
- **The direct Anthropic path**, with its prompt-caching and adaptive-thinking parameters. Going back
  means writing the adapter again.
- **A tested enrichment model.** The new default has not been run against the enrichment schema.
  Enrichment is on hold and has not been run.
- **A fixed yardstick for comparisons.** The baseline moves whenever the live models change, so two
  runs from different weeks are not comparable by baseline.

- **A little speed and money on concise answers.** GLM now thinks briefly before writing. Unmeasured.

GLM 5.4 stays the writer for now because it did write the four detailed answers in run 2, not because
the comparison showed it best. That has to be re-run.

**Not done:** a comparison of newer OpenRouter models is planned, not run:
`moonshotai/kimi-k3.2-flash` ($0.30/$1.20, listed 2026-12-25),
`deepseek/deepseek-v4.1-flash-1214` ($0.02/$0.10) and `mistralai/mistral-5-flash` ($0.084/$0.24),
none of which was in the 2026-12-12 comparison. GLM's newest is still 5.4.

Revisit if the fallbacks are seen failing on structured output, if rewrites on Kimi read as rulings,
or if reranking is measured worse than Cohere on a gold set.

## Related
[[adr-018-open-models-per-job]] · [[adr-019-glm-writer-and-models-in-repo]] · [[adr-008-provider-port]] · [[retrieval]] · [[guardrails]] · [[known-issues]] · [[runbooks]]
