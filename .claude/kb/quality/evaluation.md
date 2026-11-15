---
title: Evaluation — how quality is judged
updated: 2026-11-15
---

# Evaluation

The harness measures the **`Retriever` interface directly**, not through HTTP. Generation cannot
recover from evidence that was never retrieved, so retrieval is where the measurement belongs — and
an eval that needs a web server booted is an eval nobody runs.

## ⚠️ The current baseline is meaningless

The gold set is **four placeholder entries with empty expectation lists**, and `recallAtK`
**rewards** an empty `must`. So the baseline is a perfect 1.000 over nothing — the worst possible
starting point for a metric whose job is catching regressions.

**Fix this before trusting any number from it.** Roughly ten lines: refuse an entry with no
expectations in `loadGoldSet`, or exclude it from the aggregate and report how many were excluded.
Silent truncation reads as "covered everything" when it did not.

## The gold set

50 questions minimum, **in all three languages**, each paired with the sources that should answer
it. Phase B1 in [[roadmap]].

Two properties matter more than size:

- **Real phrasing.** Questions as a person would actually type them, not as a cataloguer would
  index them. The whole point is to measure across the vocabulary gap; questions written in the
  corpus's own words measure nothing.
- **Expected sources, not expected answers.** Recall against a known set is objective. Judging
  prose is not, and drifts with whoever is judging.

**It needs someone qualified to check the pairings.** This is the one blocker no amount of code
solves, and by design it precedes retrieval work.

## Metrics

| Metric | Target | Catches |
|---|---|---|
| Retrieval hit rate | > 0.85 | The right source never reached the model |
| Groundedness | > 0.90 | Claims not supported by what was retrieved |
| Entity resolution F1 | > 0.92 | The same narrator or concept split into duplicates |
| Hallucination rate | < 3% | Invented content |
| **Tier leakage** | **0 — not a threshold** | A fed path cited as evidence |
| **Epistemic phrasing** | audited | A scholar's opinion stated as "Islam says" |

The last two differ in kind. The first four are statistical and accept a rate. **Tier leakage is
binary** — one fed citation presented as sovereign breaks the system's central promise, and "2% of
the time" is not an acceptable statement about religious evidence.

Epistemic phrasing cannot be measured automatically with confidence. It needs periodic human audit
of sampled answers, and it is the one place where a reviewer is irreplaceable.

## Before changing retrieval

Run the eval. A retrieval change that is not measured is a guess — recall regresses silently while
every test passes.

## Related
[[retrieval]] · [[guardrails]] · [[known-issues]] · [[roadmap]]
