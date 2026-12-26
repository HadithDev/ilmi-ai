---
title: Guardrails — grounding, attribution, and the no-fatwa boundary
updated: 2026-12-26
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

## The seven rules

| # | Rule | Mechanism behind it |
|---|---|---|
| 1 | **Grounding** — only sources in this request; "I don't have verified evidence" is a complete answer | Citation validator |
| 2 | **Quotation** — verbatim, never retranslated or paraphrased inside quotes; state the grading, and state when it was never assessed | `gradeAssessed` on the node **and required on the citation** — the UI renders "grading not assessed" rather than a bare grade |
| 3 | **Say what kind of claim you are making** — the rung governs the words | `rung` on every node; tier gate |
| 4 | **Disagreement is an answer** — present each position with whose it is; never choose, average, or omit | ⚠️ **nothing in the data supports this yet** |
| 5 | **No ruling** — lay out the evidence, name what turns on details you cannot know, direct to a scholar | — |
| 6 | **The person asking** — answer what they actually asked first; plain, no lecturing | — |
| 7 | **Answer format** — a closed markup subset: `## ` headings, `- ` lists, `**bold**`. Never list sources and never add a closing disclaimer | Channels render references and the disclaimer from the citations, built by code (`ANSWER_FORMAT` in `types.ts`) |

Rule 7 used to read "plain prose, no markdown". Markdown headings and lists made long answers
readable, so it became a closed subset: the web `AnswerProse` and Telegram's HTML renderer each
handle exactly that subset and nothing else, so anything outside it would show as stray symbols.
The model listing sources itself is forbidden because a model-written list can name what was not
retrieved; the reference list is built from validated citations.

## The quotation check

Rule 2 says a quotation is verbatim. The citation validator only checks that a `[n]` names a
retrieved id; it cannot see words put inside quotation marks that the source never says. Open models
were expected to paraphrase inside quotation marks more than Claude did
([[adr-018-open-models-per-job]]), and the writer is an open model
([[adr-019-glm-writer-and-models-in-repo]]), so this
is checked mechanically, on **evidence answers only**:

- Every quoted passage of **4 or more words** (curly in either direction, `«...»`, straight) is compared against
  the retrieved source texts after normalisation (diacritics, tatweel and punctuation stripped).
  A quote with an elision (`...`) is checked piece by piece.
- If any quote is not in the sources, the answer is **rewritten once on the writer's fallback**
  (`useFallback`: DeepSeek V4 Pro, [[adr-029-deepseek-backs-the-writer]]), told which quotes were
  wrong. The rewrite replaces the answer **only if it has fewer bad quotes**; if it errors, the answer
  stands. If what is kept still fails the check, it is logged and the reader is told, not refused:
  the answer still carries validated citations, and a refusal here would punish a good answer for
  one loose quote. That is a choice, and it means the check is not a hard gate.
- **Stray words** go through the same rewrite, on every route: a word from another language in an Urdu
  or Arabic answer, such as "предостав" (`strayWords`, [[adr-030-clean-urdu-and-arabic]]). A rewrite is
  kept if it quotes better, or quotes as well with fewer stray words, and only in the same script as the
  answer. It is written without thinking: at medium effort it took about a minute.
- In streaming, the prose has already gone out; the corrected answer replaces it in the `done` event.
- Not covered: quotes shorter than 4 words, paraphrase without quotation marks, a quote assembled from
  two different sources, and a translation presented as a quote of the Arabic. Not measured for false
  rejections on Urdu or Arabic text ([[known-issues]]).

## The general route is a deliberate exception to rule 1

On 2026-12-12 the operator decided that a question needing no religious evidence may be answered
from the model's own knowledge ([[adr-017-route-before-retrieving]]). `GENERAL_RULES` bounds it:
never quote, paraphrase or attribute a hadith or verse, never name a narration, never say what
Islam teaches, permits, forbids or requires, never rule; where that would be needed, say Ilmi
answers it from verified sources and suggest asking directly. The answer is labelled "General
answer, not from Ilmi's verified sources". ⚠️ These are prompt rules, not a mechanical gate: the
citation validator has nothing to check on a route with no citations, and a misrouted religious
question would arrive here ([[known-issues]]). When the evidence route finds `none`, citations are
dropped and a short no-evidence reply is written, so rule 1's "I don't have verified evidence"
remains the answer for religious questions.

Conversation history is given to the router and writer as context and labelled as such; it is not
in the retrieved set, so it cannot be cited.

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

## The work trail shows no raw reasoning

The live trail ([[adr-020-live-work-trail]]) shows what each step did and two purpose-written
sentences (the router's reason, the judge's verdict). It never streams a model's raw reasoning:
reasoning can recall a hadith or a verse from memory, and anything on screen under Ilmi's name is
read as Ilmi's claim. The judge's sentence is told never to state a ruling.

## Related

[[retrieval]] · [[knowledge-graph]] · [[adr-005-epistemic-typing]] · [[evaluation]]
