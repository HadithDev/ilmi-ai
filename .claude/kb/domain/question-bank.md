---
title: The question bank — what Muslims ask, ranked
updated: 2026-12-17
---

# The question bank

What Muslims ask on other platforms, grouped so that one question asked in many wordings counts
once, and ranked by how often it comes up. Kept here by the operator's choice,
[[adr-023-question-bank-in-ilmi]]. **Nothing at answer time reads it**: these are other people's
questions, never evidence ([[adr-005-epistemic-typing]]).

What it is for: the real-phrasing questions the gold set needs ([[evaluation]], roadmap B1), route
labels for the router, and deciding what to build or make next.

## Tables (migration `0009`)

| Table | One row per |
|---|---|
| `asked_questions` | question as it appeared at its source: `source`, `source_id`, `url`, `question`, `language`, `topics`, `asked_at`, `score`, `answers`, `views`, `engagement`, `cluster_id`, `similarity`. Unique on (`source`, `source_id`) |
| `asked_question_clusters` | group of the same question: `rank` (1 = most asked), `canonical` wording, `languages`, `topics`, `size`, `sources`, `popularity` |
| `question_harvests` | run, with a JSON report per source, or the error |

No author is ever stored, and no answer: the fatwa-site datasets carry their scholars' answers,
which are their work, so only the question and a link are kept.

## Sources

| Source | `source` | Popularity signal | Licence |
|---|---|---|---|
| Islam Stack Exchange, newest first back to the start | `stackexchange` | views, else votes and answers | CC BY-SA, link kept |
| Hugging Face datasets via datasets-server (default `minhalvp/islamqa`, 3,355 IslamQA questions) | `huggingface:<dataset>` | none — every row counts as an asker | per dataset card |

**Not collected, on purpose:** Reddit (free API is non-commercial only), Quora, X and TikTok (terms
or price), Ilmi's own conversations (too few users yet).

⚠️ **Stack Exchange serves no page past 25 without a key** (a 400, so 2,500 questions — the first
harvest stopped exactly there). The source restarts at page 1 with `todate` set to the oldest
question seen. A `STACKEXCHANGE_KEY` would lift the limit; none is set. A full pass is about 160
requests of the 300 a day an IP gets, so **two full harvests in one UTC day run out**; a run that
does fails the source (keeping what is stored) rather than counting as complete, which would
delete every question it did not reach.

⚠️ **`IslamQA/islamqa` cannot be read through datasets-server**: it answers `SplitsNotFoundError`
("the split names could not be parsed from the dataset config", second harvest, 2026-12-17). The
first harvest reported this as 0 rows and no error; an empty answer now fails the source with what
the server said. `minhalvp/islamqa` is the default instead.

⚠️ A dataset config called `default` is not a language label. Passed through as one, it dropped all
3,355 `minhalvp/islamqa` rows on the second harvest; only a config named like a language is used.

⚠️ The Hugging Face column names were **not checked** before the first run — huggingface.co is not
reachable from the development sandbox. The source finds the question column by name and fails
the source loudly if it cannot, rather than guessing.

## How a harvest works

`packages/core/src/questions/`. Per source: collect, clean (markup, links, e-mail addresses and
phone numbers removed; 8–500 characters), detect language (`en`/`ur`/`ar`; anything else is
dropped; Roman Urdu reads as English), upsert. A source that finishes a full pass with no error
also deletes what it no longer returns. A source that fails mid-way is reported and the harvest
goes on.

Then every question is embedded with bge-m3 and **leader-clustered in memory**: most engaged
first, each joins the nearest leader at cosine ≥ the threshold, else leads a new cluster. Comparing
to the leader, not any member, stops chains merging different questions. The clusters are
replaced in one transaction, so a reader sees the old ranking until the new one is complete.

**Popularity** = (questions + their engagement) × (1 + 0.5 per extra source). `engagement` is a
percentile *within* the question's source, 0..1, because Stack Exchange views and a dataset with no
numbers cannot be compared raw; a source with no numbers gives everyone 0.5.

### The threshold

`HARVEST_THRESHOLD` defaults to **0.85**. It started at 0.80, a guess from the only bge-m3 reference
points measured ([[enrichment]]: 0.829 for the same text across languages, 0.505 for an unrelated
sentence). The first live harvest (2026-12-17, 2,500 Stack Exchange questions) showed 0.80 too
loose: of the 20 joins between 0.800 and 0.807, most were different questions read side by side —
"is forbidding the halal shirk?" under "what is shirk?", "praying while driving" under "praying on a
plane", "may a woman pray during menses" under "may she recite Qur'an during menses". 0.85 is the
next guess, not a measurement. Every run prints the 20 joins nearest the threshold: if those are
different questions, raise it; if obvious paraphrases sit apart in the top list, lower it.

## Running it

See [[runbooks]] → *Harvest the question bank*.
