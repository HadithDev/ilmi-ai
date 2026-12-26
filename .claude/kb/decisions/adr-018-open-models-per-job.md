---
title: "ADR-018: Choose the model per job, and move toward open models behind a comparison"
updated: 2026-12-26
status: accepted · Claude fallback superseded by ADR-027
---

# ADR-018 — A model per job, open models behind a measured comparison

## Context

Every job ran on Claude: Haiku 4.5 for the router, small-talk replies and the judge/planner, Opus 5.5
for the answer writer. The operator (Ahmad) chose the direction below on 2026-12-12.

- **The writer is the cost.** It is roughly 85% of per-answer cost (Opus 5.5 at $4 / $20 per M
  tokens input / output, per the comment in the code). Open models are roughly 10x cheaper on public
  tracker prices. ⚠️ **Unverified against OpenRouter's own catalogue**; the comparison tool's `list`
  mode prints the real prices.
- **A candidate exists.** The DeepSeek V4 family topped open-weight models on the UrduMMLU benchmark
  (arXiv 2606.07167). A general benchmark says little about grounded, cited answers in Urdu or
  Arabic over our own corpus, which is what has to be measured.
- **Deciding steps want speed, not size.** Routing is a short classification on every message and sits
  on the latency path. Opus was explicitly **not** chosen for routing or judging.
- **LiteLLM was considered and is not needed.** OpenRouter already gives one API across all of these
  models; LiteLLM would be one more service to run.

## Decision

1. **The model is a per-job setting.** `MODEL_ROUTE`, `MODEL_QUICK`, `MODEL_REFLECTION` and
   `MODEL_GENERATION` each take any OpenRouter model id. Unset keeps the Claude default. The target
   is an open model for the writer and cheap, fast models for the router, chat replies and
   judge/planner, with Claude kept as the fallback.
2. **No default changes until a side-by-side test of 30 questions has been run and read.** As of this
   change every default is still Claude. The comparison tool (`apps/server/src/ops/compare-models.ts`,
   run by the `compare-models` workflow, see [[runbooks]]) exists for that purpose.
3. **A failing override falls back once to the job's Claude default** and logs "model override failed,
   using default". Any error except HTTP 402 triggers it (a 402 is the account, not the model, so
   retrying elsewhere would only fail again). Streams fall back only before the first byte.
4. **Overrides are sent what open models need.** `reasoning: {enabled: false}` when the agent asks
   for no thinking (concise), because open hybrid models think by default; `provider:
   {require_parameters: true}` when a structured-output schema is used (the router), because
   structured output support is per endpoint.
5. **Evidence answers get a quotation check** ([[guardrails]]): open models paraphrase inside
   quotation marks more, and the `[n]` citation validator cannot see that. An answer with a quote not
   in the sources is rewritten once on the Claude default.
6. **A concise evidence answer the judge calls `partial` gets one more search** ([[retrieval]]),
   because cheaper judging should not turn into thinner evidence.

## Consequences

Given up:

- **Claude's proven adherence to the grounding rules for the writer.** Opus follows
  `GROUNDING_RULES` in a way we have watched; an open model's adherence is not measured by us yet.
- **Prompt-caching behaviour tuned for Anthropic.** The stable `GROUNDING_RULES` prefix was arranged
  for Anthropic's caching. Whether an open model's endpoint caches it, and what that does to the
  price, is not measured.
- **A single known behaviour.** Open models are served by many endpoints with differing quality and
  quantisation; the same id can answer differently depending on which provider OpenRouter picks.
  Pinning a provider is possible and not done.
- **Latency and cost when the quote check fires.** A rewrite is a second writer call on Claude. If it
  fires often, the saving shrinks and the median answer slows.
- **Urdu and Arabic quality is not measured by us.** The benchmark above is the only evidence; the
  30 questions include Urdu and Arabic evidence questions, which is a small sample.
- **More surface to misconfigure.** A mistyped id degrades to the default with a warning rather than
  failing, which is safe and also means a wrong override can sit unnoticed in the logs.
- **Rejected: LiteLLM** (a service to run for something OpenRouter already does) and **Opus for
  routing and judging** (latency on every message for a short classification).

Revisit (and write the superseding ADR) if the comparison shows quote failures or misrouting above
Claude's, a drop in answers that cite correctly, or if quality complaints arrive after a switch.
Results of the comparison, once run, belong here or in a successor, with the date and the model ids.

## Related
[[adr-017-route-before-retrieving]] · [[adr-008-provider-port]] · [[retrieval]] · [[guardrails]] · [[known-issues]] · [[runbooks]]
