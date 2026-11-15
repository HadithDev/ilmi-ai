---
title: Decision register — every decision, and what it gave up
updated: 2026-11-15
---

# Decision register

One row per decision. **The "gave up" column is the point** — an ADR that lists only benefits is
advocacy, not a decision record.

| ADR | Decision | What it gave up | Status |
|---|---|---|---|
| [[adr-001-read-only-consumer]] | Ilmi authors no religious content; it consumes and derives | A scholar console here · fast corrections · independence from upstream | accepted |
| [[adr-002-neo4j-over-relational-graph]] | Neo4j for the corpus and its vectors | One database · raw speed · SQL · mature vector tooling | accepted |
| [[adr-003-bun-and-hono]] | Bun + Hono, TypeScript everywhere, no Python | The entire Python RAG ecosystem · in-process model hosting | accepted |
| [[adr-004-spa-over-ssr]] | Vite SPA for the app, separate site for indexable content | Organic search on the chat app · one frontend | accepted |
| [[adr-005-epistemic-typing]] | Two axes — epistemic rung × provenance tier — on every node and edge | Simplicity · in-place promotion of good fed data · some genuinely useful answers | accepted |
| [[adr-006-source-registry]] | A registry of sources, not `z.literal("hadith-translation")` | A compile-time single-publisher guarantee · a breaking change at the boundary | accepted · **not built** (A1) |
| [[adr-007-citation-union]] | `Citation` becomes a union over hadith · verse · tafsir · passage, and carries `gradeAssessed` | A single flat shape · churn in six UI files | accepted · **not built** (A2) |
| [[adr-008-provider-port]] | One provider port for chat and embeddings, with `LLM_PROVIDER` | Directness · provider-specific features · a single known-good path | accepted · **not built** (A3) |
| [[adr-009-corpus-enrichment-profiles]] | Enrichment depth scales inversely with corpus size | Uniformity · recall on books · a simpler worker | accepted · **not built** (A4) |
| [[adr-010-book-scoped-enrichment]] | Enrichment is book-scoped, triggered by `book.sync_completed` | Freshness for a trickle · producer simplicity · statelessness | accepted · **not built** (A5) |

## Open questions, not yet decided

These block work and are the operator's call, not an engineering one.

| Question | Blocks | Why it is not mine to decide |
|---|---|---|
| **Madhhab stance** — when schools differ, present all / follow one / stay neutral? | C2, and the shape of the position model | The most consequential religious-product decision in the system. Built toward "present all, each named" |
| **Who reviews answers** before this is public | Launch | A named person, not a process |
| **Grading** — scrape Darussalam gradings, or ship marked "not independently assessed"? | The authenticity claim | Scraping is a contract change in both repos; both options are honest, one is far more useful |
| **Tafsir editions in scope** — all 15, or a ranked subset? | Answer composition | Qurtubi and Jalalayn are classical; Maududi and Sayyid Qutb are 20th-century and contested. Presenting them unranked implies equivalence |

## Related
[[roadmap]] · [[working-agreement]] · [[system-overview]]
