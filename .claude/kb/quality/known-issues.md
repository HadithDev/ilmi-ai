---
title: Known issues
updated: 2026-11-15
---

# Known issues

Skim before proposing a change. Several are traps where the obvious fix breaks something else.

Severity: **critical** blocks correctness of answers · **high** blocks a phase · **medium** real but
worked around · **low** cosmetic or deferred.

## Critical

### The authenticity gate filters nothing
`gradeAssessed` is true for **1 of 12,367** nodes. Upstream's `status` column defaults to `sahih`
and nothing writes it after import; neither publishable book had a grading column in its source. So
`RETRIEVAL_GRADE_FILTER = ["sahih"]` excludes nothing. The *second* half is now fixed —
`Citation` requires `gradeAssessed` and the UI renders "grading not assessed" instead of a bare
grade ([[adr-007-citation-union]]) — so a reader is no longer misled. The underlying gap remains:
nothing has actually graded the corpus.
Darussalam gradings are available from sunnah.com for both books but need a richer `Grade` enum in
*both* repositories.

### Nothing can represent a disagreement
`GROUNDING_RULES` rule 4 instructs the model never to flatten a disagreement. There is no
`Position`, `Madhhab` or `Issue` node, so the agent can comply only when retrieved texts disagree
visibly in their own wording. For fiqh across four madhahib, mostly they will not. Phase C2.

## High

### No embeddings exist
Zero `Embedding` nodes, no writer, no provider. Semantic retrieval is absent, not degraded.
Phase A4.

### No answer path
`POST /v1/ask` returns 501. Retriever and agent both throw by construction. Phase B2–B3.

### The gold set scores 1.000 over nothing
Four placeholder entries with empty expectation lists, and `recallAtK` **rewards** an empty `must`.
So Phase B's baseline is a perfect score by construction — the worst possible starting point for a
metric meant to catch regressions. ~10-line fix: refuse or exclude an entry with no expectations
rather than scoring it.

### Nothing is deployed
No `ilmi-server` ECR repository, no `ilmiTaskRole`, no registered task definition, no service.
CloudWatch confirms the queue has never carried a message. Phase A7.

### `PUBLICATION_ILMI_QUEUE_URL` is unset
Set in no task definition, so `destinations.js` resolves the ilmi destination `enabled: false` and
`outbox.enqueue` **writes nothing while reporting success**. Upstream's
`scripts/ops/ilmi-sync-wire-up.sh set-env` does it — but only once `publication/` is in the deployed
image, or it switches on a code path that is not there.

### Upstream `publication/` is uncommitted
1,732 lines untracked in the Hadith Translation working tree, with the Ilmi sync service on top. One
`git clean` loses the bridge. **Not ours to commit** — another agent owns that tree.

## Medium

### No isnad chains
0 of 12,367 narrations have one. 2,875 narrators and 34,153 links are already scraped for Nasai and
never loaded; `Narratordetails` lacks the external-identity columns. The cheapest real
differentiator available. Phase B4.

### Tafsir is unreviewed
All 93,153 sections are `reviewState: imported`, bulk-loaded 2026-02-01. There is no review path for
tafsir upstream at all. Honest today because the state travels with every section; a problem the
moment anyone wants to claim one was checked.

### The provider situation is inconsistent
`models.ts` pins Anthropic ids and config requires `ANTHROPIC_API_KEY` — which the ingest worker
demands and never uses — while the intended provider is OpenRouter, which nothing reads.
[[adr-008-provider-port]].

### `claude-opus-5.5` is newer and cheaper than the pinned `claude-opus-5`
$4/$20 against $5/$25 per million. A free upgrade, not yet taken.

## Low

### `Hadiths.reference` is empty corpus-wide
Citations are synthesised as `collection + conventionalId`. Both parts are real; the string is not
stored anywhere upstream.

### One orphan row
A single Musnad Ahmad Urdu translation with no Arabic or English sibling.

## Fixed, kept for the pattern

These are the **silent-failure class** — everything reported healthy. Suspect this class first when
something returns empty rather than erroring.

| Was | Why it was invisible |
|---|---|
| The live queue path rejected 82% of the corpus | The bolt driver **drops** `undefined` map entries rather than sending null, so Neo4j rejected the statement for a missing parameter. The batched path had `?? null` and the live path did not — bulk loads looked perfect |
| Keyword search returned nothing for weeks | The full-text index was declared over `matnAr`/`matnEn` while ingestion writes `matn_ar`/`matn_en`. An index over absent properties reports **ONLINE at 100%** and returns no rows — indistinguishable from an empty corpus |
| `applySchema` could never repair that | `CREATE … IF NOT EXISTS` is what makes a boot-time schema idempotent, and what makes it incapable of correcting an existing wrong index. Now detects drift and drops first |
| One replay discarded a whole chunk | Postgres **aborts** a transaction on a constraint violation; catching the exception in JavaScript does not un-abort it. Now `ON CONFLICT DO NOTHING` |
| A hard-coded `grade: "sahih"` in the UI | `MessageTurn` spread a literal onto every card regardless of what the citation said. The contract now makes that unexpressible — `gradeAssessed` is required and the card qualifies it |
| A renamed field silently became version 0 | `payloadVersion` → `sentVersion`; the missing field defaulted to 0, so every freshly-synced row was then classified *stale*. Now throws — `0` is a legitimate version and absence cannot be folded into it with `\|\|` |

## Related
[[roadmap]] · [[decision-register]] · [[ingestion]]
