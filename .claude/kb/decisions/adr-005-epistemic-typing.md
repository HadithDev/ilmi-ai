---
title: "ADR-005 — Epistemic typing alongside provenance"
updated: 2026-11-08
status: accepted
---

# ADR-005 — Epistemic typing alongside provenance

## Context

The original design had one trust axis: data is either **sovereign** (from the Hadith Translation
system, citable) or **fed** (web research or model inference, never citable). That axis answers
*who vouches for this*.

Bringing tafsir into the corpus showed it is not sufficient. A verified hadith and a verified
passage of Ibn Kathir are both sovereign, both human-sourced, both citable — and they are not the
same kind of statement. One is a transmitted report about what the Prophet ﷺ said. The other is one
named scholar's reading of a verse.

Presenting them identically is not a presentation flaw. It attributes a human judgement to
revelation, which in this domain is a religious error rather than a UX one. "Islam says X" where X
is a commentator's opinion is the single most likely way this system could mislead someone while
appearing perfectly well sourced.

## Decision

Carry **two independent properties** on every node and every edge:

- **`rung`** — what kind of claim it is: `revelation` → `transmitted` → `interpretation` →
  `reasoned` → `derived`
- **`tier`** — where it came from: `sovereign` | `fed`

They vary independently. A tafsir passage can be sovereign (an edition we hold) or fed (a summary
found on a website); both are `interpretation`, only one is citable.

Three consequences are enforced in code rather than in a prompt:

1. **Path tier is the minimum over the whole path**, nodes and edges alike (`pathTier`). Fed data is
   more dangerous as a *connector* than as a source: a derived edge joining two sovereign narrations
   leaves both endpoints checking out while the reasoning that joined them was invention. Checking
   endpoints catches nothing. One fed hop makes the whole chain uncitable.
2. **`interpretation` and `reasoned` require attribution** (`REQUIRES_ATTRIBUTION`). The whole
   meaning of a tafsir passage is that *this commentator* read the verse this way, so the edition is
   a graph node and not a string property — a traversal that cannot reach the edition cannot satisfy
   the rule.
3. **Tier leakage is a defect, not a rate.** The other quality metrics are statistical and accept a
   threshold. One fed citation presented as sovereign breaks the system's central promise, and "it
   happens 2% of the time" is not an acceptable statement about religious evidence.

## What this gave up

- **Simplicity.** One boolean became two enums plus path arithmetic. Every retrieval query now
  carries provenance logic, and every new node type has to be placed on the ladder deliberately.
- **The option of promoting good fed data in place.** A well-sourced web finding cannot be relabelled
  sovereign by a model deciding it looks reliable; promotion needs a human review path that does not
  exist yet. That is the intended cost, but it does mean research findings accumulate unusable until
  that path is built.
- **Some genuinely useful answers.** A question whose only available support is `reasoned` or `fed`
  now yields "I don't have verified evidence for this" instead of a hedged answer. That is correct
  and it will sometimes feel unhelpful.
- **Cheap graph rewrites.** Adding the axes to a graph holding one corpus was a migration. The same
  change against hadith + Qur'an + tafsir + web-fed material would have been a rewrite, which is why
  it landed before the corpus grew rather than after.

## Alternatives rejected

- **Provenance tier alone.** Cannot distinguish a hadith from a commentary on it. Rejected on the
  category-error argument above.
- **Infer the rung from the node label at query time.** Works until a label carries mixed kinds, and
  pushes the rule into every query rather than onto the data. Writing it on the node means a new
  retrieval path cannot forget it.
- **Prompt the model to attribute properly.** A prompt is a request. These need to be guarantees:
  the citation validator and the tier gate are mechanical for the same reason.

## Related

[[ingestion]] · [[knowledge-graph]] · [[guardrails]] · [[adr-001-read-only-consumer]]
