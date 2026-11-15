---
title: Guardrails — grounding, attribution, and the no-fatwa boundary
updated: 2026-11-15
---

# Guardrails

Product rules, not prompt wording. They live in code where a reader can find them and a test can
assert on them: `GROUNDING_RULES` in `packages/core/src/agent/types.ts` is the stable, cached prefix
of every generation request.

## Why these specific rules

Published evaluations of general models on Islamic questions report four recurring failures:

1. fluent guidance that is wrong,
2. citations to works that do not exist or do not say that,
3. **schools of thought conflated without distinction**,
4. **no acknowledgement of uncertainty**.

Rules 1–2 below address the first two; rule 4 the third; rule 5 the fourth. They are not stylistic
preferences.

## The six rules

| # | Rule | Mechanism behind it |
|---|---|---|
| 1 | **Grounding** — only sources in this request; "I don't have verified evidence" is a complete answer | Citation validator |
| 2 | **Quotation** — verbatim, never retranslated or paraphrased inside quotes; state the grading, and state when it was never assessed | `gradeAssessed` on the node **and required on the citation** — the UI renders "grading not assessed" rather than a bare grade |
| 3 | **Say what kind of claim you are making** — the rung governs the words | `rung` on every node; tier gate |
| 4 | **Disagreement is an answer** — present each position with whose it is; never choose, average, or omit | ⚠️ **nothing in the data supports this yet** |
| 5 | **No ruling** — lay out the evidence, name what turns on details you cannot know, direct to a scholar | — |
| 6 | **The person asking** — answer what they actually asked first; plain, no lecturing | — |

## The gap in rule 4

**There is no `Position`, `Madhhab` or `Issue` node.** The graph cannot represent that two scholars
answer the same question differently.

So today the agent can comply only when the retrieved texts disagree *visibly in their own
wording* — sometimes true for hadith, mostly not for fiqh across four madhahib. Until Phase C2
lands, rule 4 is an instruction with nothing behind it. Recorded here rather than left to read as a
working feature.

## The no-fatwa boundary

Ilmi gives religious context and evidence. It does not rule, and it does not resolve scholarly
disagreement by choosing a side. Most real questions turn on circumstances the system cannot know —
the right response names that and points to a qualified scholar.

This is not a disclaimer appended to an answer. It shapes what retrieval gathers and what the prose
is allowed to assert.

## Attribution is structural

An unattributed `interpretation` is indistinguishable from a claim about what Islam says. This is
why `TafsirEdition` is a **node** and not a string property: a traversal that cannot reach the
attribution cannot satisfy the rule, so the graph makes the rule reachable rather than hoping the
prompt remembers.

## Related

[[retrieval]] · [[knowledge-graph]] · [[adr-005-epistemic-typing]] · [[evaluation]]
