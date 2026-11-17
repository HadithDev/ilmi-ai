---
title: The library surface
updated: 2026-11-17
---

# The library surface

What Ilmi can cite, counted from the graph and shown to the reader.

## One endpoint

`GET /v1/library` — **unauthenticated**, deliberately. "What can this cite?" is the question
somebody asks *before* deciding whether to trust the system; putting it behind a login would mean
demanding credentials before disclosing the basis for every answer.

Backed by `librarySummary()` in `packages/core/src/graph/library.ts`, a single Cypher aggregation
over `:Collection` and `:Hadith`. It is counted at request time from the graph — not from the
upstream corpus, not from the sync ledger, not from a list of books we intend to hold. If a
narration was sent and never arrived, it is absent here, which is the point.

## Ahadith and translations are different numbers

Sahih Bukhari is ~7,185 narrations and ~21,028 translations — the same hadith in Arabic, English
and Urdu. A reader asking "how many ahadith do you have" means the first. The contract returns
`hadithCount` and `translationCount` separately and the UI labels both, because conflating them
overstates the corpus threefold.

## Enriched is the number that matters

`enrichedCount` counts narrations carrying embeddings. A narration without them is **in the graph
and unreachable by retrieval** — it cannot be cited, so it cannot appear in an answer.

So:

- the chat's grounding strip quotes `totals.enriched`, never `totals.hadith`
- a collection card states "N of M are searchable" whenever they differ
- the spine on the shelf is *filled* to `enriched / hadith`

Showing the ingested total alone would promise more than the system can answer from. That is the
whole reason the field exists.

## The shelf

`apps/web/src/routes/Sources.tsx`. Spine **width** encodes narration count (square-rooted, so a
large collection cannot crush the rest), **fill** encodes the enriched fraction. A half-ingested
book therefore looks half-ingested without reading a number — the same inversion the design
tokens describe (`packages/ui/src/styles/tokens.css`), where the interface recedes and the corpus
has presence.

Colours are assigned deterministically by name from a manuscript palette, so a collection keeps its
colour between visits. A shelf that reshuffles is a shelf you cannot learn.

## Routing

`/sources` is a real URL — it is meant to be linked to. `App.tsx` carries ~20 lines of `history`
handling rather than a router: there is one extra path, and the server already serves `index.html`
for any non-API path. The moment a conversation needs its own URL, that stops being enough.

## Related
[[retrieval]] · [[enrichment]] · [[known-issues]]
