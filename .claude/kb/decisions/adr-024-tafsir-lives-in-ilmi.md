---
title: "ADR-024: Tafsir lives in Ilmi's database"
updated: 2026-12-26
status: accepted · partly built
---

# ADR-024 — Tafsir lives in Ilmi's database

**Supersedes the tafsir part of [[adr-022-one-writer-per-data-kind]].** Everything else in ADR-022
stands (its question-bank line is settled separately by ADR-023, question bank in Ilmi). Hadith
Translation records the tafsir decision as its ADR-019.

## Context

ADR-022, merged earlier on 2026-12-17, said Ilmi imports nothing directly and that tafsir, QUL's
included, is imported into Hadith Translation first. The operator corrected it the same day:
hadith lives in Hadith Translation because it is corrected, checked and rendered there; tafsir
needs none of that and exists to derive Ilmi's answers, so **tafsir books live in Ilmi, QUL's
tafsir is imported into Ilmi's database, and Muslim Tube takes tafsir from Ilmi if it ever needs
it.**

Ilmi holds **no tafsir today**. The 93,153 sections it once had lived only in Neo4j and went with
it ([[adr-012-retire-the-graph]]); `tafsir.published` is dead-lettered by `apps/ingest`.

## Decision

1. **Ilmi is the home of tafsir.** New editions, QUL's first, are imported into Ilmi's Postgres by
   an importer in this repo, and vectorised here.
2. **The 15 editions in Hadith Translation are copied across once**, then Hadith Translation adds
   no more.
3. **Muslim Tube reads tafsir from Ilmi**, if it ever needs it. Its existing `LocalTafseer` rows stay
   where they are.
4. **This is an import, not authorship.** Rule 1 still holds: every section records where it came
   from (edition, author, source dataset), stays `interpretation` rung, and is never edited here.
5. **The datastore must stay disposable.** For a corpus Ilmi owns, "rebuild by replay" means
   replaying the **source files**, so the original QUL downloads are kept (object storage), and an
   import is re-runnable from them.

## Consequences

### What it gave up

- **"Ilmi consumes and derives" in its simple form.** Ilmi now has a corpus with no upstream system
  to replay from; the raw files are the upstream, and losing them makes the corpus unrebuildable.
- **One home for all source text.** Hadith and the Qur'an are in Hadith Translation, tafsir here.
- **A review path.** Tafsir arrives `reviewState: imported` and nobody reviews it; the open question
  of which editions are in scope ([[decision-register]]) still applies.
- **Licence certainty.** QUL marks its tafsirs "licence not yet confirmed" (sampled 2026-12-12).
  See [[known-issues]].
- **Muslim Tube availability.** Tafsir in Muslim Tube, if it is ever served from here, goes down
  when Ilmi does, on the same single node.

### Built, and not built

**Built (2026-12-26):** the tafsir tables and the QUL importer, [[adr-026-tafsir-import-append-only]]
and [[tafsir]]. Raw files are **not** in object storage yet: the import replays from QUL's public
links, checked against recorded md5s.

**Not built:** the one-off copy of Hadith Translation's 15 editions, retrieval over tafsir, and any
endpoint Muslim Tube could read. Phase C territory on the [[roadmap]].
