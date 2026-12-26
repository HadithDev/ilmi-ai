---
title: "ADR-028: Plan the search, search by meaning and by word, and read every hadith before using it"
updated: 2026-12-26
status: accepted
---

# ADR-028 — Plan, search wide, rank once, read each, look again

Decided 2026-12-26. The owner, on a live answer whose trail said *Searched for "Is there a hadith
about being kind to neighbours?"*: searching with the question's own text is not the way to find the
right hadith; break it into smart steps, and say whether a graph is needed.

**Supersedes the search half of [[adr-017-route-before-retrieving]]** (router phrasings, the
speculative raw search, judging the set as a whole, the concise-only "second look on partial"). Its
routes, depths and fail-toward-`evidence` rule stand.

## Context

What was wrong, read from the code and the corpus counts:

1. **A third of the library could not be found.** Vectors exist only for enriched narrations. Counted
   12 to 17 December: 22,127 of 33,334 enriched. The missing 11,207 include all but 3 of Abu Dawood and all
   but 8 of Tirmidhi. Vector search was the only search.
2. **The raw question was often the only query**, because the router often returned nothing
   ([[adr-027-open-models-only]]).
3. **Nothing compared results across phrasings.** Each was ranked against its own phrasing and the
   lists were taken in turn, so a loose phrasing's best hit displaced a good phrasing's second.
4. **The reranker read the wrong text**: the snippet that matched, usually a question our own
   enrichment wrote, not the narration.
5. **The five nearest were cited whatever they said.** The judge described the set; it could not
   remove a narration that did not belong.
6. **Traversal was arbitrary**: any narration of the same kitab, or by the same narrator, `ORDER BY
   id`, unranked.

## Decision

Evidence answers go through these steps, each shown in the work trail:

1. **Plan** (`agent/search-plan.ts`, job `plan`). A model names what a hadith would have to be about,
   then writes up to 4 English phrasings and up to 3 short sets of exact words each in English,
   Arabic and Urdu. It runs beside the router, so it adds little wait. Its output is used only to
   search. Entries over four words are dropped, because a sentence from memory is a quotation.
2. **Search, all at once** (`retrieval/library.ts`): by meaning (the question and each phrasing, four
   vector kinds), **by word** (Postgres full text over every narration, migration 0011), and by
   reference ("Bukhari 6014", read by rule).
3. **Rank once.** Lists merge by reciprocal rank; the reranker reads up to 60 narrations, in the
   question's language, against the **question**.
4. **Read each** (`agent/evidence.ts`, job `reflection`). A model reads the top 12 (20 if detailed)
   and returns which answer directly, which are related, what is missing, and what to search next.
   **Only accepted narrations reach the writer.**
5. **Look again** if something is missing: once for concise, up to `RETRIEVAL_ROUNDS` (default 2) for
   detailed, using the reader's new searches plus the narrations **placed within three of an accepted
   one in the same chapter**. Everything new is ranked and read the same way.

### No graph

Not Neo4j, and not a graph layer. A hadith question is nearly always one hop: find the narrations
that speak to it. Published comparisons find plain retrieval as good or better on that kind of
question, and graphs ahead on multi-hop ones ([arXiv 2502.11371](https://arxiv.org/abs/2502.11371),
[2604.09666](https://arxiv.org/abs/2604.09666), which also finds agentic search narrows that gap;
both read as search summaries only, the papers were not reachable). The relations we use (chapter,
place in the book, narrator) are joins in Postgres, and [[adr-012-retire-the-graph]] stands. Two
things would reopen it: questions about chains of narrators, or verses, tafsir and fiqh linked
several steps deep. The cheaper next step is a table of **parallel narrations**.

### Why these parts

Word search plus vectors plus reranking is the best-supported combination found: Anthropic measured
retrieval failures falling 49% with contextual embeddings and BM25 together and 67% with a reranker
added ([contextual retrieval](https://www.anthropic.com/news/contextual-retrieval), not on hadith).
Work on Qur'an and hadith reports BM25 with a tuned reranker near the top
([arXiv 2603.23972](https://arxiv.org/abs/2603.23972), search summary only).

## Consequences

Given up:

- **Speed and simplicity.** One more model call always, up to two more when the first round falls
  short, and a bigger ranking request (60 narrations, not 20 snippets).
- **A narration the reader wrongly rejects is gone**, where before the writer would at least have
  seen it. The reader is a small model and is unmeasured on Urdu and Arabic judgement; it reads the
  English text when there is one.
- **Narrator links.** `kitabSiblings` and `sharedNarrator` are removed. The narrator tables stay.
- **The planner can be wrong.** It leans on a model's memory of the literature. The question itself is
  always searched too, and a failed plan falls back to it alone.
- **Migration 0011 blocks writes** to `hadith_translations` while the index builds. Measured on a
  synthetic corpus of the same size (100,002 rows, local Postgres 16): 14 s. Word search took 8 ms for
  a distinctive phrase and about 170 ms for a word in one narration of seven.
- **Un-enriched narrations are now cited.** They carry the same grade, tier and rung gate, in SQL.

Word search is Postgres full text, not BM25: it has no notion of a rare word counting for more. The
reranker makes up for that; a BM25 extension is the upgrade if it does not. Urdu has no stemmer, so
Urdu words must match whole.

Measure with `compare-models.yml`, mode `search` ([[runbooks]]). It checks that well-known narrations
are found, and nothing else; the gold set is still empty.

## Related
[[adr-017-route-before-retrieving]] · [[adr-012-retire-the-graph]] · [[adr-020-live-work-trail]] · [[adr-027-open-models-only]] · [[retrieval]] · [[known-issues]] · [[runbooks]]
