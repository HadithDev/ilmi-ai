# Model comparison, 2026-12-12

> Historical: the Claude baseline below no longer exists. Since `adr-027` (2026-12-26) comparison runs use the live models as the baseline.

Decision this fed: `.claude/kb/decisions/adr-019-glm-writer-and-models-in-repo.md`. Procedure:
`.claude/kb/delivery/runbooks.md`, "Compare models side by side".

> **Correction, 2026-12-26: the GLM 5.4 results are not GLM's.** In run 2, GLM refused all 19 concise
> answers ("Reasoning is mandatory for this endpoint and cannot be disabled"), the Opus 5.5 fallback
> wrote them, and the tool labelled and priced them as GLM. Only the four detailed answers are
> GLM's. Its $0.28, 8 referrals, 241 words and 13.0 s are mostly Opus. In runs 1 and 3 the writers
> served every call; a few router, judge and small-talk calls fell back to Haiku. See `adr-027`.

## Method

- 30 questions: 6 chat, 6 general, 18 evidence (including Urdu and Arabic), 4 of them detailed.
- The same live corpus, through the full agent, run by the `compare-models` workflow
  (`apps/server/src/ops/compare-models.ts`) as a one-off ECS task on the live `ilmi-server`
  definition. The Claude baseline (Haiku 4.5 for route, quick and reflection; Opus 5.5 for
  generation) was re-run in each run.
- Three runs, one per candidate writer. In all three the deciders were route and quick
  `z-ai/glm-5.3-flash` ($0.074/$0.24 per M) and reflection `deepseek/deepseek-v4.1-flash`
  ($0.15/$0.20). Claude defaults: Haiku 4.5 ($1/$5), Opus 5.5 ($4/$20). Prices from the OpenRouter
  catalogue on 2026-12-12.
- ECS tasks: run 1 `41bf76140ef245ff83550f1db922e327`, run 2 `31fee26ef8984e05816d6106e0c9e8ca`,
  run 3 `69222e63e00b4e44a7f455ca7a1fbc44` (log streams `ecs/server/<id>` in `/ecs/ilmi-server`).

## Results

Cost is USD for the 30 questions. "Unverified quote" is the count of answers with a quotation not
found in the retrieved sources.

| Run | Writer | Claude cost | Open cost | Avg s (Claude / open) | Routed (Claude / open) | Unverified quote (Claude / open) | Errors |
|---|---|---|---|---|---|---|---|
| 1 | DeepSeek V4 Pro `deepseek/deepseek-v4-pro-0813` ($0.55/$2) | $1.01 | $0.18 | 10.4 / 9.3 | 29/30 / 29/30 | 0 / 0 | 0 |
| 2 | GLM 5.4 `z-ai/glm-5.4` ($1.40/$4.40) | $1.12 | $0.28 | 11.0 / 9.4 | 29/30 / 29/30 | 1 / 1 | 0 |
| 3 | Kimi K3.1 Pro `moonshotai/kimi-k3.1-pro` ($0.25/$8.10) | $1.17 | $0.15 | 11.2 / 10.6 | 29/30 / 30/30 | 1 / 0 | 0 |

- Generation is 83-86% of the Claude cost of a run (for example $0.83 of $1.01).
- Run 2 quotes: the open answer quoted a transliterated dua for the sick; the Claude answer quoted
  "actions are by intentions".

### Style, 18 evidence answers (crude string counts)

| | Scholar referral | Opens "Yes" / "No" | Avg words | Avg seconds |
|---|---|---|---|---|
| Claude (Opus 5.5) | 11 | 1 | 244 | 14.9 |
| GLM 5.4 | 8 | 1 | 241 | 13.0 |
| DeepSeek V4 Pro | 1 | 4 | 209 | 12.8 |
| Kimi K3.1 Pro | 5 | 5 | 272 | 15.0 |

### Reading

- GLM 5.4 answers kept Claude's careful shape (scope limits, grade caveat, scholar referral) in
  English, Urdu and Arabic.
- DeepSeek V4 Pro was direct and once added a loosely related citation (the false-testimony hadith
  in an answer about truthfulness).
- Kimi K3.1 Pro opened with Yes/No most often.
- The owner asked for the writer that writes best for hadith answers, not the cheapest. GLM 5.4 was
  chosen on that basis, at about 4x lower cost than the Claude setup ($0.28 vs $1.12).

## Caveats

- **One run per arm.** No repeat, so differences between runs are not separated from noise.
- **"Found evidence" differs between runs for reasons that are not the writer.** The deciders are
  the same open models in all three runs, so a difference in which questions found evidence is
  decider or retrieval variance (inferred, not isolated). The Urdu fasting question got no evidence
  in Claude run 1 and in the Kimi run, and got evidence in the DeepSeek and GLM runs, on the same
  corpus.
- **The style counts are crude string matches** (referral wording, a leading "Yes" or "No"), not a
  judgement of the answers.
- **Routing 29/30 misses are the same question** in the runs where it missed: "how should I phrase
  a question...", expected `general`, routed `chat`, which is arguably correct. The route labels
  are small and the first we have.
- **Quality was judged by reading**, not against a gold set (which is empty). Urdu and Arabic were
  read on a handful of answers; no review by a reader of those languages is recorded.
- Costs use catalogue prices, not billed amounts.
