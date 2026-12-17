---
title: Ingestion — how the corpus gets here
updated: 2026-12-17
---

# Ingestion

> **⚠️ Neo4j is retired.** Narrations live in Postgres (`packages/core/src/corpus/`) and vectors in
> Qdrant (`packages/core/src/vectors/qdrant.ts`). The graph package has been deleted. Anything
> below describing Cypher, bolt, `:Hadith` nodes or `NEO4J_*` configuration is a record of how this
> used to work, not of how it works. See [[adr-012-retire-the-graph]].

Hadith and the Qur'an are derived from the Hadith Translation system. **Tafsir is the exception**:
it is imported straight into Ilmi, from QUL and from Hadith Translation's 15 editions
([[adr-024-tafsir-lives-in-ilmi]], not built). Nothing is authored here either way. Books go to
Hadith Translation first ([[adr-022-one-writer-per-data-kind]]); the question bank lives here
(ADR-023).
Design reasoning for the trust model is in [[adr-005-epistemic-typing]]; the contract of record is
`packages/contracts/src/ingestion.ts` and `scripture.ts`.

## What arrives

Four corpora, three of them new as of 2026-11-08. All measured against production, not estimated.

| corpus | upstream table | volume | rung |
|---|---|---|---|
| hadith translations | `Hadithtranslations` | 22,537 rows / 7,708 hadith | `transmitted` |
| Qur'an | `Verses` | 6,236 / 6,236 — complete | `revelation` |
| tafsir | `VerseTafseerSections` | 93,156 = 15 editions x 6,236 | `interpretation` |
| verse↔hadith links | `VerseHadiths` | 5,214 over 1,425 verses | `transmitted` |

Publishable hadith by collection: **Sahih Bukhari** 2,526 (ar 2,463 / en 2,451 / ur 2,388) ·
**Sunan Nasai** 5,181 (ar 5,103 / en 5,116 / ur 5,015) · one orphan Musnad Ahmad Urdu row.

Re-measure before sizing anything on these. The set grew 73% in five weeks — 13,034 translations on
2026-10-03, 22,537 on 2026-11-08 — and 7,245 sign-offs landed in the first week of November alone.

## The gate is PROCESSED, with the sign-off carried as data

By instruction the sync gate is upstream's terminal `PROCESSED` stage — 129,363 translations /
49,656 hadith across 18 books, including all six canonical collections. The human sign-off is no
longer the gate; it travels as `provenance.verification` (`ai_checked` | `human_verified`) so an
answer can tell a reader which kind of checking a text has had.

That distinction is load-bearing: **four of the six canonical collections have zero human
sign-offs.** Collapsing the two would present 106,826 machine-checked texts as though a scholar had
read them.

`SYNCABLE_SQL` and `NEEDS_SYNC_SQL` live in `publication/ilmiSync.js` upstream. "Needs sync" is a
**version comparison**, never a boolean — a row synced and then corrected is *in* Ilmi carrying
superseded wording while its status still says `synced`.

### A sign-off arrives at the same version

Upstream's human sign-off changes no text, so it does not move `version`. Up to 2026-12-17 the
ingest guard was strictly `newer version wins`, so every sign-off that arrived after its text was
thrown away as stale. Measured that day: ~14,500 translations human-verified upstream still read
`ai_checked` here. `upsertTranslation` now also applies an event at the **same** version when its
`verification` or `signed_off_by` differs, and it clears the enrichment marker only when the
**matn** changed. A sign-off costs no re-enrichment.

## What is coming: a completion event

Ilmi has no way to know a book is finished, so enrichment has no non-arbitrary trigger.
`book.sync_completed` solves that and gives reconciliation for free — see
[[adr-010-book-scoped-enrichment]]. Not built.

## The older, stricter predicate

`PUBLISHABLE_SQL` upstream still means **a named human sign-off** and other code reads it with that
meaning. Upstream uses "verified" for three different things and the
other two leave text nobody has read:

```sql
t.stage = 'PROCESSED'
  AND t."verifiedCheckedAt" IS NOT NULL      -- a named person signed this off
  AND t."isActive"  IS DISTINCT FROM false   -- nullable: `= false` drops legacy rows
  AND t."isDeleted" IS DISTINCT FROM true
  AND h."isDeleted" IS DISTINCT FROM true
```

Mirrors `PUBLISHABLE_SQL` in the upstream repo's `publication/eventBuilder.js`. If that changes,
this changes.

## Order is load-bearing

**Qur'an → hadith → tafsir → links.** A tafsir section attaches to a verse and a link needs both
endpoints; running out of order leaves them `held` rather than applied. `held` is not an error — see
below. The bootstrap runner enforces this order even when the caller lists stages otherwise.

## The kitab is the topical backbone

Upstream's own topic tables are effectively empty — `Hadithtopics` 1 row, `Hadithkeywords` 26,
`Topichadithreferences` 0, corpus-wide. The kitab is the only complete topical structure the corpus
has, and situational questions are answered out of it: *is my fast still valid* → The Book of
Fasting, *what should I be doing as a qawwam* → The Book of Wedlock plus Qur'an 4:34.

⚠️ **The two publishable books store it in different columns**, and upstream's event builder reads
only one:

| | `chapterName` | `bookVolumeId` |
|---|---|---|
| Sunan Nasai | 5,181 / 5,181 | 0 |
| Sahih Bukhari | **0** / 2,526 | 2,526 / 2,526 |

So every publishable Bukhari event ships with no topical structure, and because the field is
optional nothing complains. The bootstrap extractor COALESCEs the two and records which answered in
`chapter.source`. **The upstream event builder still has this defect** — see "What is outstanding".

## Language is derived, never defaulted

`normaliseLanguage` returns `null` rather than guessing, because upstream's own normaliser treats
anything unrecognised as Arabic. For tafsir that is not enough: `VerseTafseerSections.language`
holds only `Arabic` / `English` / `Unknown`, and 31,180 sections are `Unknown`. Their script settles
it (`apps/ingest/src/bootstrap/language.ts`):

| edition | Urdu-exclusive letters | resolved |
|---|---|---|
| Al Baghwi | 0.0% | Arabic |
| Bayan ul Quran | 99.8% | Urdu |
| dawateislami | 100.0% | Urdu |
| Fe-Zalul-Quran Syed Qatab | 100.0% | Urdu |
| Tazkir ul Quran | 100.0% | Urdu |

24,944 Urdu sections become usable without a single guess. Anything the script cannot settle is
rejected.

## `held` is a normal outcome

A projection returns `applied`, `stale` or `held`. `held` means a dependency has not arrived yet —
most often a verse-hadith link whose hadith is not signed off. Only **171 of 1,736** linked hadith
are currently publishable, so this will be the common case for months. Treating it as failure would
fill the dead-letter queue with routine waiting and bury the failures that matter.

## Two ways in

| path | what it is | when |
|---|---|---|
| **outbox → SQS → worker** | upstream's transactional outbox, one queue per destination. Owns dedupe keys, per-destination payload versions, a dispatch ledger and retraction triggers. | steady state |
| **bootstrap** (`apps/ingest/src/bootstrap/`) | reads upstream read-only, builds contract-valid events, pushes them through the same `handleEvent` | seeding, and verifying a contract change against real rows |

The bootstrap is not a second producer and must not grow into one — none of the outbox's guarantees
can be reconstructed from outside that transaction. It opens its session
`default_transaction_read_only` so the read-only guarantee does not depend on every future query in
that file being careful.

```bash
# validates every payload against the contract, writes nothing, needs no Neo4j
UPSTREAM_DATABASE_URL=... bun run apps/ingest/src/bootstrap/run.ts --dry-run

# seed, in dependency order
UPSTREAM_DATABASE_URL=... bun run apps/ingest/src/bootstrap/run.ts --only quran,hadith
```

Reaching production upstream needs a tunnel (`scripts/ops/db-tunnel.sh` in the upstream repo).
Note **5433 is taken by the `ilmi-postgres` container** — use `HADITH_TUNNEL_PORT=5439`. RDS refuses
unencrypted connections, and through a tunnel the certificate names the RDS endpoint rather than
localhost, so TLS is `require` for loopback and full verification everywhere else.

Verified 2026-11-08: **127,140 events built from production, zero contract failures**, three
rejections for genuinely empty tafsir content.

## What is outstanding

| | severity |
|---|---|
| **The authenticity gate filters nothing.** `gradeAssessed` is true for 1 of 7,708 hadith. `sahih` is an importer else-branch and neither publishable book had a grading column in its source. Darussalam gradings are available from sunnah.com for both books but need a richer `Grade` enum in both repos. | high |
| **Upstream's event builder omits Bukhari's kitab** (reads `chapterName` only). The bootstrap works around it; the outbox path does not. | high |
| **`PublicationOutbox` / `PublicationCursors` do not exist in production** — migrations `20261003000001/2/3` are untracked and unapplied, so the outbox path has never run there. | high |
| **Narrator chains: 0 of 7,708 publishable hadith have one.** `Hadithnarrators` holds 29 links corpus-wide; `Narratordetails` lacks the external-identity columns. Scrape and load scripts exist upstream and have not been run. | medium |
| **Tafsir is unreviewed.** All 93,156 sections are `reviewState: imported`. There is no human review path for tafsir upstream at all. | medium |
| **One graph write per event.** The tafsir load runs at roughly 100 writes/sec, so a full corpus pass takes ~15 minutes. Fine for a seed, too slow for a replay — needs `UNWIND` batching. | low |
| `Hadiths.reference` is empty on every row; citations are synthesised as `collection + conventionalId`. | low |

## Related

[[adr-005-epistemic-typing]] · [[knowledge-graph]] · [[enrichment]] · [[adr-006-source-registry]] ·
[[adr-010-book-scoped-enrichment]] · [[runbooks]] · upstream repo's `docs/kb/delivery/publication-to-ilmi.md`
