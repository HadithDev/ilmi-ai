---
title: "ADR-019: GLM 5.4 writes the answers, and the model choice lives in the repository"
updated: 2026-12-26
status: accepted · Claude fallback superseded by ADR-027, and its GLM measurements invalid (see there)
---

# ADR-019 — An open writer, chosen by reading, and a model file that deploys

Decided 2026-12-13 by the operator, after the comparison [[adr-018-open-models-per-job]] required.
Results, method and caveats: `eval/reports/2026-12-12-model-comparison.md`.

## Context

[[adr-018-open-models-per-job]] made the model a per-job setting and kept every default on Claude
until a 30-question side-by-side had been run and read. It was run three times on 2026-12-12, once
per candidate writer, on the same live corpus, with the same open deciders and the Claude baseline
re-run each time (prices from the OpenRouter catalogue, 2026-12-12).

- **The writer is the cost, confirmed.** Generation is 83–86% of the Claude cost of a run (for
  example $0.83 of $1.01). Cost of the 30 questions: Claude $1.01–$1.17; DeepSeek V4 Pro writer
  $0.18, GLM 5.4 writer $0.28, Kimi K3.1 Pro writer $0.15.
- **No candidate failed the safety counts.** Errors 0 in all six arms. Answers with an unverified
  quote: 0 vs 0 (DeepSeek), 1 vs 1 (GLM; the open one was a transliterated dua for the sick, the
  Claude one "actions are by intentions"), 1 vs 0 (Kimi). Routing 29/30 on every arm except the open
  side of run 3 (30/30, same router model, so run-to-run variance); the one miss is the same question
  each time and arguably correct.
- **Style differed, and style is the point here.** On the 18 evidence answers, by crude string count:
  scholar referral Claude 11, GLM 8, Kimi 5, DeepSeek 1; opening with "Yes"/"No" Claude 1, GLM 1,
  DeepSeek 4, Kimi 5. Reading: GLM 5.4 kept Claude's careful shape (scope limits, grade caveat,
  scholar referral) in English, Urdu and Arabic; DeepSeek V4 Pro was direct and once added a loosely
  related citation (a false-testimony hadith in an answer about truthfulness); Kimi opened with
  Yes/No most often. Latency was within about 1.5 s of Claude on every arm.
- **The operator asked for the writer that writes best**, because the answers are about hadith, not
  the cheapest. GLM 5.4 was chosen on that basis; it also costs about 4x less than the Claude setup
  ($0.28 vs $1.12).
- **A console edit is invisible to review.** The deploy copies the live task definition and swaps
  only the image ([[known-issues]], "A deploy never applies `infra/ecs/*.json`"), so an env var set
  in the console survives deploys, appears in no diff, and nobody can tell from the repository which
  model is answering religious questions.

## Decision

1. **Switch the four steps.** route `z-ai/glm-5.3-flash`, quick `z-ai/glm-5.3-flash`, reflection
   `deepseek/deepseek-v4.1-flash`, generation `z-ai/glm-5.4`.
2. **The choice lives in `infra/ecs/models.json` and is applied at deploy.** The Register task
   definitions step of `.github/workflows/deploy.yml`, for `ilmi-server` only, sets `MODEL_<JOB>`
   from that file on the copy of the live definition. An empty string **removes** the variable, so
   the step returns to its Claude default (Haiku 4.5 for route, quick and reflection; Opus 5.5 for
   generation). It is removed rather than blanked because `env.ts` rejects an empty `MODEL_*` at
   boot. The resulting `MODEL_*` lines are printed in the deploy log. Rollback is editing the file
   (an empty string, or another id) and merging to `main`; every push to `main` deploys.
3. **The ADR-018 fallback is unchanged.** On an error from the override model (except HTTP 402) a
   call retries once on the Claude default; streams only before the first byte. The quotation check
   and the citation validator ([[guardrails]]) are unchanged and now guard a non-Claude writer.

## Consequences

Given up:

- **Opus 5.5's more careful phrasing.** Opus referred to a scholar in 11 of 18 evidence answers, GLM
  in 8 (crude string count). Rule 4 of the project, "religious context, never a ruling", is the
  rule that loosens first; see [[known-issues]], "Open writer phrases rulings more readily than Opus".
- **Independence from providers.** An open model is served by whichever OpenRouter endpoint is
  chosen; availability, quantisation and quality vary by provider and the id is not pinned. The
  Claude fallback covers an error, not a quietly worse endpoint.
- **A measured Urdu and Arabic quality.** It was judged by reading answers to 30 questions, not by a
  gold set (the gold set is still empty, see [[known-issues]]). A reader of Urdu and Arabic has not
  reviewed them (inferred from the record: none is recorded).
- **The console as a place to change a model.** The file overrides any console edit of `MODEL_*` on
  every deploy for these four variables, silently if someone forgets. An emergency console edit
  lasts only until the next push to `main`.
- **A Claude writer for religious text.** A non-Claude model now writes religious answers, so the
  quotation check and citation validator carry more weight than they did when Opus wrote them. The
  comparison saw one unverified quote per arm at most, in 18 evidence answers: small numbers.
- **One run each.** Differences between arms are partly noise ([[known-issues]], "Run-to-run
  variance in whether evidence is found").

Alternatives considered:

- **DeepSeek V4 Pro** (`deepseek/deepseek-v4-pro-0813`, $0.55/$2 per M). Cheapest of the credible
  writers per answer in practice ($0.18 per 30), but it phrased rulings and referred to a scholar
  once in 18 answers, and added a loosely related citation. Rejected on style, not cost.
- **Kimi K3.1 Pro** (`moonshotai/kimi-k3.1-pro`, $0.25/$8.10 per M). Cheapest overall ($0.15), and its
  run happened to route 30/30 with the same router model, but opened with Yes/No in 5 of
  18 answers and referred to a scholar in 5. Rejected on style.
- **Keep Opus 5.5.** Best phrasing, about 4x the cost. Not rejected on merit: it is the fallback
  and one empty string away.
- **Haiku 5.5 as the router.** Now priced $0.10/$0.50 per M. **Not tested.** An option to revisit,
  not a decision.

Revisit, and supersede this ADR, when: a gold-set score exists and shows the writer losing to
Claude; a reader of Urdu or Arabic finds errors in the open writer's answers; scholar referral or
ruling phrasing gets worse in use; or providers for these ids show an outage or quality pattern.

## Related
[[adr-018-open-models-per-job]] · [[adr-017-route-before-retrieving]] · [[retrieval]] · [[guardrails]] · [[known-issues]] · [[runbooks]]
