---
title: Tafsir — the corpus Ilmi owns
updated: 2026-12-26
---

# Tafsir

Ilmi's tafsir lives in its own Postgres, imported from QUL (Tarteel's Quranic Universal Library)
([[adr-024-tafsir-lives-in-ilmi]], how: [[adr-026-tafsir-import-append-only]]). **Imported, not yet
used**: nothing at answer time reads these tables, and nothing is in Qdrant. Retrieval over tafsir
is roadmap C4's remaining half.

## What is held

108 QUL editions are listed in `packages/core/src/tafsir/qul-tafsir-sources.json`. A full run on a
scratch database (2026-12-26) imported **107**; one is empty as QUL publishes it. The result:
**462,363 sections**, every one compared byte for byte against its source file, about **1.2 GB**
in Postgres. Languages: Arabic 55; Bengali, English and Urdu 5 each; Russian 4; Indonesian and
Turkish 3; Persian and Kurdish 2; one each for 23 more.

Before any production run, check `tafsir_imports` for what production actually holds. The scratch
numbers are what the files contain.

## Tables

| table | one row per | notes |
|---|---|---|
| `tafsir_editions` | edition | `edition_id` = `qul:<QUL resource id>`. `rung` is `interpretation`; `review_state` is `imported`; `licence_state` is `unconfirmed`; `author` is **NULL**, because QUL ships none |
| `tafsir_imports` | attempt to import a file | **the import log**: source URL, file md5 and size, status (`running`, `complete`, `failed` or `empty`), counts, content md5, anomalies, error. Never deleted |
| `tafsir_sections` | passage of commentary | `ayah_key` (where QUL put the text), `from_*`/`to_*`, `ayah_keys[]` (every ayah it explains; GIN-indexed), `text_html` exactly as shipped, `text_plain` derived for search |
| view `tafsir_current_sections` | section of each edition's current import | **read this, not the table.** It joins the edition's name, language, author, rung, licence and review state |

"What does edition X say about 2:255" is `WHERE edition_id = $1 AND '2:255' = ANY(ayah_keys)` on
the view. Use an `IN` list or `= ANY` with a scalar; see the drizzle array trap in CLAUDE.md.

## How QUL's files are shaped

One SQLite table per file, `tafsir(ayah_key, group_ayah_key, from_ayah, to_ayah, ayah_keys,
text)`, with one row per ayah. When a passage explains several ayahs, the text sits on the first
row and the others have empty text and point at it through `group_ayah_key`. A section is a row
with text.

Measured on all 108 (2026-12-26):

- **Four files repeat every row twice.** Three repeat it byte for byte, and the importer drops the
  copies after proving them identical. The French mukhtasar's copies **disagree** at 79:20–21:
  its first copy gives 79:20 the commentary of 79:21. The manifest names those two ayahs
  (`laterCopyWins`), and the discarded rows are stored whole in the import's `anomalies`. Any
  conflict that is not named refuses the whole edition.
- **Indonesian Jalalayn (`qul:41`) has NULL text on all 6,236 rows.** It is marked `knownEmpty`
  and logged as `empty`. If QUL fills it in, the md5 changes and the run fails until someone
  updates the manifest on purpose.
- **Three file names are shared by different editions** (`tafsir-as-saadi.db.zip` ×3,
  `tafsir-al-tha-alibi.db.zip` ×2). Key anything on the slug or id, never the filename. A local
  test that did not do this is how it was found.
- **`ayah-dependency-graphs` (`qul:563`) is not commentary.** It is Arabic grammatical parse
  trees (i'rab) as SVG, 65 MB of markup, filed as tafsir by QUL. It is imported as published.
  **Leave it out when tafsir is vectorised**, or it will crowd real commentary out of search.
- 18 editions have sections whose text is only markup (17,318 in total). They are kept, so the
  content checksum stays honest, and counted in `anomalies`.
- 9 editions leave ayahs without commentary (19,754 in total). Fathul Majid covers only 206 of
  6,236 ayahs, al-Wajiz 1,645, and the dependency graphs 2,435.

## Running it

`.github/workflows/import-tafsir.yml` runs `dist/import-tafsir.js` as a one-off task on the
deployed `ilmi-server` image, with 2 GiB of memory: a full run peaked at 720 MB, and the server's
limit is 1 GiB. To start it, commit a change to `.github/tafsir-import-request.json` on main, in
a merge of its own (`{"only": ""}` for all; slugs or ids to narrow it). Never ship that commit in
the same merge as importer code, because the run uses the image already deployed.

Each edition is imported in one transaction. Sections are read back and compared (md5 and byte
length of every text) before the import is marked `complete` and made current. A failure leaves a
`failed` row and nothing else. A re-run skips editions already imported from the same md5. When
QUL re-exports a file, update its md5 in the manifest on purpose: the import then adds a new
import and moves `current_import_id`, and the old sections stay. Every other table in the
database is counted before and after, and the output says whether any of them shrank.

A full local run takes about 2 minutes. It downloads about 315 MB from
`static-cdn.tarteel.ai/qul-exports/`; these links are public and need no QUL account.

## Related
[[adr-024-tafsir-lives-in-ilmi]] · [[adr-026-tafsir-import-append-only]] · [[ingestion]] ·
[[retrieval]] · [[known-issues]] · [[roadmap]]
