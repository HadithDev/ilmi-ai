---
title: "ADR-029: GLM 5.4 keeps writing, DeepSeek V4 Pro backs it, and a rewrite must be better to replace"
updated: 2026-12-26
status: accepted
---

# ADR-029 — GLM 5.4 writes, DeepSeek V4 Pro backs it

Decided 2026-12-26, from the first writer comparison in which every answer was written by the model
it is credited to. **Supersedes the `generation` fallback in [[adr-027-open-models-only]]** (Kimi
K3.1 Pro) and the "a failed rewrite is kept" rule in [[adr-018-open-models-per-job]].

## Context

30 questions through the live pipeline, one run each. Full numbers:
`eval/reports/2026-12-26-writer-comparison.md`.

| | GLM 5.4 | Kimi K3.1 Pro |
|---|---|---|
| Cost per answer, whole pipeline | $0.0053 | $0.0104 |
| Average seconds per answer | 5.7 | 8.9 |
| Wrote its private notes into the answer | 0 of 22 | 3 of 27 |

With thinking turned off, Kimi sometimes thinks in the answer itself: *"I need respond to user polite
email asking for leave. Should follow instructions…"*. One of the three was on the **live** setup,
where Kimi rewrites answers that misquote: an Urdu answer on kindness to parents reached the reader
as English notes. The 2026-12-12 answers show the same in two of Kimi's, missed at the time.

That rewrite also exposed two faults in the quote check. It read Urdu quotation marks (`”…“`)
backwards, so it checked the prose between quotations and sent sound answers to be rewritten. And it
kept a rewrite whatever it said: nine bad quotes replaced two.

## Decision

1. **GLM 5.4 stays the writer.** Half the cost, faster, no leaks.
2. **DeepSeek V4 Pro is the backup writer and does the rewrite.** Open-weight, another vendor, can turn
   thinking off, no leaks in its 2026-12-12 run. $0.89/$1.51 per M.
3. **A rewrite replaces the answer only if it has fewer bad quotes.** It is told which quotes were
   wrong. If neither is clean, the reader is told, as before; if the rewrite errors, the answer stands.
4. Curly quotation marks open or close by turn, so both directions are read.

## Consequences

Given up:

- **DeepSeek V4 Pro's style is the bluntest tested**: on 2026-12-12 it opened with "Yes" or "No" 4
  times in 18 and referred to a scholar once. It writes only when GLM fails or misquotes.
- **DeepSeek now backs three jobs and leads three.** A DeepSeek outage and a GLM outage together leave
  nothing; before, Kimi was a third vendor.
- **Its rewrites are unmeasured.** The leak was found by reading, and nothing mechanical looks for one.
- A misquoting answer can now be kept where a differently misquoting rewrite would have replaced it.

GLM is not clean either: one Urdu answer had an Italian word in it ("qualità"). One run each, so
small differences mean nothing.

## Related
[[adr-027-open-models-only]] · [[adr-019-glm-writer-and-models-in-repo]] · [[adr-018-open-models-per-job]] · [[guardrails]] · [[retrieval]] · [[known-issues]]
