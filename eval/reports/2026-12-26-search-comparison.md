# Search comparison, 2026-12-26

Old search against the plan, search and read pipeline (ADR-028), on the live library, with
`apps/server/src/ops/search-eval.ts`. 41 questions: 39 have a hadith any student would expect,
recognised by words in its English text, and 2 have no answer in the library.

**What it does not show.** The questions were written by the people who built the search, and nobody
qualified has reviewed the results. It checks one expected hadith per question, not the rest of the
evidence. Differences of one or two questions are within run-to-run noise: the same search scored 34
and 33 first places in two runs.

## Run 1: is the new search better?

| | Question alone | Old (question + 3 phrasings) | New | New, DeepSeek V4.1 Flash 1214 |
|---|---|---|---|---|
| Expected hadith in the five used | 35/39 | 34/39 | **38/39** | 37/39 |
| Expected hadith first | 24/39 | 23/39 | **34/39** | 33/39 |
| Nothing cited when nothing answers | 0/2 | 0/2 | **2/2** | 2/2 |
| Average seconds, without planning | 0.8 | 1.3 | 12.3 | 12.7 (planning included) |

The old search was given the new planner's phrasings, which are probably better than the router's
were, so its score is if anything flattering.

DeepSeek V4.1 Flash 1214 is cheaper and no better, so it was not adopted.

## Run 2: does planning and reading need the model to think?

| | Thinking at low effort | No thinking |
|---|---|---|
| Expected hadith in the five used | 38/39 | 37/39 |
| Expected hadith first | 33/39 | 35/39 |
| Nothing cited when nothing answers | 2/2 | 2/2 |
| Search and read, median / p90 / slowest | 12.8 / 17.2 / 21.6 s | **2.3 / 4.1 / 5.1 s** |
| Planning, median / p90 / slowest | 4.7 / 9.9 / 14.9 s | **0.9 / 1.5 / 1.7 s** |
| Cost of both, 41 questions | $0.059 | **$0.019** |

At low effort 13 readings returned nothing: the model spent all 3,000 tokens thinking, and the
fallback model did the work. Thinking was turned off for both steps.

Both misses without thinking are the neighbour question, in English and in Urdu. It answered with
other hadith on kindness to neighbours, not the "Gabriel kept urging me" one the test looks for.
Without thinking the reader also accepts slightly more loosely: it kept five for "is cleanliness part
of faith?" where the thinking run kept two.
