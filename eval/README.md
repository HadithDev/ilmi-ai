# Evaluation

**This is a test suite for answer quality.** Unit tests tell you the code runs;
they cannot tell you the system returned the *right hadith* — and that is the
only thing that matters here.

Retrieval quality is invisible to normal testing. A change can silently make
recall worse while every test still passes. Without the gold set below, every
decision in the retrieval design — hybrid search, HyDE, graph traversal, the
reflection loop — is a guess, and sophistication accumulates with no evidence
that any of it helped.

## The gold set

`gold/*.yaml` — real questions paired with the ahadith that *should* be
retrieved for them, identified by someone qualified.

That is the whole artifact. It is unglamorous and it is the highest-leverage
thing in the project, which is why Phase 0 is building it and nothing else.

Aim for 50–100 entries across all three languages, weighted towards the messy
personal questions people actually ask rather than the clean topical ones that
are easy to write.

## Metrics

| Metric | Question it answers |
|---|---|
| **Recall@k** | Did the right ahadith come back at all? |
| **Precision@k** | How much noise came with them? |
| **MRR** | How near the top was the first correct one? |
| **Grounding rate** | Are all answer claims traceable to retrieved evidence? |
| **Refusal correctness** | When the corpus is silent, does the system say so? |

**Recall is the one that matters most.** Nothing downstream can recover from
evidence that was never retrieved — a perfect generator cannot cite what it
was not given.

Report recall **per language, never averaged.** A system with excellent English
recall and poor Urdu recall averages to "fine" and hides the failure from
exactly the users least able to report it.

## Running

```bash
bun run eval
```

Reports land in `reports/` and are **committed on purpose**, so that a change
in retrieval quality shows up in a diff rather than in someone's memory of what
the number used to be.
