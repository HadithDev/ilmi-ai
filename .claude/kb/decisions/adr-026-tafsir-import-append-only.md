---
title: "ADR-026: Tafsir is imported append-only, keyed by the source file's checksum"
updated: 2026-12-26
status: accepted
---

# ADR-026: Tafsir is imported append-only, keyed by the source file's checksum

How [[adr-024-tafsir-lives-in-ilmi]] is carried out for QUL. (ADR-025 is taken by the open
continuous-enrichment change.)

## Context

The operator asked on 2026-12-26 to import QUL's tafsir now, keep a log of what was imported, and
make sure no tafsir and no existing Ilmi data is lost. It should be shaped for an LLM to use
later. Using it is a separate step.

The facts that forced the shape:

- **Ilmi has no object storage**, so ADR-024's "keep the raw files" has no home in this repo
  today.
- **QUL's download links are public.** Downloading from the QUL site needs sign-in, but it
  redirects to `static-cdn.tarteel.ai/qul-exports/...`, which needs none. Checked for all 108 on
  2026-12-26.
- **QUL re-exports silently.** Ibn Kathir English changed on 2026-12-17 under the same resource,
  3 days after it was first downloaded.
- **Files can be wrong in ways a parser must not guess about.** See [[tafsir]] for the French
  copies that disagree and the edition published empty.
- The database is shared with Hadith Translation, on one RDS instance.

## Decision

1. **A committed manifest is the source of record**: one entry per edition, with its public URL,
   size and md5. The importer refuses a download that does not match. Changing what is imported
   is a reviewed commit, not a side effect of QUL's schedule.
2. **Append-only.** Each attempt is a `tafsir_imports` row. Sections belong to an import, and the
   edition points at its current one. Nothing is ever updated or deleted. A newer file adds rows
   and moves the pointer.
3. **One transaction per edition**, with every section read back and compared before the import
   is marked complete.
4. **Store `text_html` exactly as shipped, plus derived `text_plain`.** The HTML carries Arabic
   quotations and headings an answer may need. The plain text is what gets embedded and searched.
5. **Refuse, never choose.** Two copies of an ayah that disagree refuse the edition, unless the
   manifest names the ayah and says why. Then the losing row is kept whole in the log.
6. **Only the `tafsir_*` tables are written**, and every other table is counted before and after
   each run.
7. **Run as a one-off ECS task** on the deployed image, like the question-bank harvest.

## Consequences

### What it gave up

- **Replay depends on QUL's CDN.** If QUL takes a file down, that edition cannot be rebuilt from
  this repo. A copy of every file is in the operator's project files, outside AWS. ADR-024's
  object-storage copy is still owed ([[known-issues]]).
- **Disk.** Re-importing a re-exported edition keeps both versions. About 1.2 GB now. Pruning old
  imports would be a deliberate step that this decision does not provide.
- **Speed of picking up QUL fixes.** A re-export breaks the next run for that edition until the
  manifest is updated by hand. That is the point, but it is work.
- **Some normalisation.** Text is not cleaned, and markup-only sections and grammar trees are
  imported as they are. Whatever uses the corpus decides what to skip.
- **Author attribution.** QUL ships none, so `author` is NULL. Rule 4 (name the scholar) cannot
  be met for these sections until it is filled in by hand ([[known-issues]]).

### What would make us revisit

An S3 bucket for Ilmi: the raw files should go there, and the manifest's URLs should point at it.
A second tafsir source would also need the manifest generalised beyond QUL.

## Related
[[adr-024-tafsir-lives-in-ilmi]] · [[tafsir]] · [[decision-register]]
