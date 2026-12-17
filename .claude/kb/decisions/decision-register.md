---
title: Decision register — every decision, and what it gave up
updated: 2026-12-17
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
| [[adr-006-source-registry]] | A registry of sources, not `z.literal("hadith-translation")` | A compile-time single-publisher guarantee · a breaking change at the boundary | **implemented** |
| [[adr-007-citation-union]] | `Citation` becomes a union over hadith · verse · tafsir · passage, and carries `gradeAssessed` | A single flat shape · churn in six UI files | **implemented** |
| [[adr-008-provider-port]] | One provider port for chat and embeddings, with `LLM_PROVIDER` | Directness · provider-specific features · a single known-good path | **implemented** |
| [[adr-009-corpus-enrichment-profiles]] | Enrichment depth scales inversely with corpus size | Uniformity · recall on books · a simpler worker | **implemented** |
| [[adr-010-book-scoped-enrichment]] | Enrichment is book-scoped, triggered by `book.sync_completed` | Freshness for a trickle · producer simplicity · statelessness | accepted · **not built** (A5) |
| **Vectors leave the graph for pgvector** | Neo4j's 1 GB page cache breaks at ONE collection: Bukhari alone is ~208k vectors. Split behind a port; graph keeps what a citation is made of | A dedicated store would scale two orders further; vectors and narrations can now disagree | [[adr-011-vector-store-split]] (superseded by [[adr-012-retire-the-graph]]) |
| **Retire Neo4j entirely** | One index must serve hadith AND books, or cross-corpus ranking cannot be fused honestly. What was left in the graph — narrations, the version ledger, the work queue — is relational | Multi-hop isnad analysis; the Verse and Tafsir corpora have no projection at all | [[adr-012-retire-the-graph]] |
| **Channels own their users; Ilmi stores an opaque subject** | Mirroring Muslim Tube's accounts makes Ilmi hold a directory it has no reason to hold; federation costs key distribution to defend against a threat the service credential does not change | Knowing who asked; cross-channel identity; a namespace enforced by anything but the adapter | [[adr-013-external-channel-subjects]] |
| **The daily allowance is counted in tokens, from the messages table** | A question is not a unit of cost, and a count kept in a process resets on deploy and never saw the bill | Exactness at the boundary — the last answer of the day can overshoot by one; a SUM in the hot path | [[adr-014-token-allowance]] |
| **The Telegram bot is public, bounded per user and per channel** | The operator wants anyone to use it; accounts are free, so a per-user allowance alone bounds nothing | A fair ceiling (one heavy user can exhaust it for all); groups; exactly-once delivery | [[adr-015-telegram-public-bot]] |
| **Open-source scanners gate every deploy, not paid GitHub Advanced Security** | A malicious package, a new fixable critical CVE or a leaked key must stop the pipeline before install, build or push; all repositories are private and GHAS is paid | GitHub UI and alerts; push-time blocking; deterministic builds (a new CVE can block a deploy); automatic scanner upgrades; static analysis | [[adr-016-open-source-ci-security-gates]] |
| **Route a message before retrieving for it** | A greeting failed with a 402 because every answer reserved a 16,000-token cap, and the operator decided (2026-12-12) that questions needing no evidence may be answered from the model's own knowledge, labelled | "Answer only from retrieved sources" for the `general` route; a guarantee that a religious question is searched (misrouting unmeasured); one Haiku call per message; a free tool-calling agent (rejected for cost, latency and citation validation) | [[adr-017-route-before-retrieving]] |
| **Choose the model per job; move toward open models only after a 30-question comparison** | The answer writer is ~85% of per-answer cost (Opus 5.5, $4/$20 per M); open models are roughly 10x cheaper (public tracker prices, unverified against OpenRouter); the operator chose the direction on 2026-12-12. Defaults unchanged until the comparison is run | Claude's proven grounding adherence for the writer; Anthropic-tuned prompt caching; one known provider behaviour; Urdu/Arabic quality unmeasured by us; latency when the quote-check rewrite fires. LiteLLM rejected | [[adr-018-open-models-per-job]] |
| **GLM 5.4 writes the answers; the model choice lives in `infra/ecs/models.json` and is applied at deploy** | The 2026-12-12 comparison: generation is 83–86% of cost, GLM 5.4 kept Claude's careful shape and costs ~4x less ($0.28 vs $1.12 per 30 questions); the operator chose the best writer for hadith, not the cheapest. A console edit of a model is invisible to review | Opus 5.5's phrasing (scholar referral in 11 of 18 evidence answers vs 8); independence from OpenRouter providers; Urdu/Arabic judged by reading 30 questions, not a gold set; console edits of `MODEL_*` are overwritten at every deploy; a non-Claude model now writes religious answers. DeepSeek V4 Pro, Kimi K3.1 Pro rejected on style | [[adr-019-glm-writer-and-models-in-repo]] |
| **Show the agent's real work trail live, and store it with the answer** | The operator asked (2026-12-13) for ChatGPT-style live progress in Ilmi and Muslim Tube that is "what it actually is doing", not hard-coded; the old `status` stages were replayed after planning and never stored | Raw model reasoning (could recall a hadith from memory, rule 2); a non-English trail; private model ids; per-round expander streaming; two prompts now emit a sentence more, unmeasured | [[adr-020-live-work-trail]] |
| **The answer language comes from the question, not a picker** | The operator removed Muslim Tube's language picker on 2026-12-13: a reader who has just typed a sentence in Urdu should not have to say so again, and the English default is wrong for exactly the readers least likely to change it. Arabic and Urdu share a script and are told apart by the letters Urdu adds | Asking for an answer in a language you did not write in (Telegram's `/lang` is the last place that remains); accuracy on Arabic that quotes an Urdu or Persian word; transliteration, which reads as English. A model call to identify the language was rejected for a round trip on every question | [[adr-021-answer-language-from-the-question]] |
| **Hadith Translation owns the source corpus and every new one; Ilmi holds derived data only; Muslim Tube keeps its own data** | The Qur'an exists twice (Hadith Translation, and Muslim Tube's own seeders); books, QUL and the question bank had no agreed home. Chosen 2026-12-13, settled 2026-12-17 with Muslim Tube's data left untouched | Importing a dataset straight into Ilmi (QUL included); speed for new corpora; a single Qur'an; Ilmi as the one API apps read from; one merged database | [[adr-022-one-writer-per-data-kind]] |
| **The question bank lives in Ilmi's database, not Hadith Translation's** | The operator asked on 2026-12-17 to keep the harvested questions "in a new table in ilmi", minutes after ADR-022 named Hadith Translation as their home. They are other people's questions, never cited, rebuilt from the sources each run | One home for collected data (ADR-022); "Ilmi imports nothing from a third party" without exception; stored vectors and incremental runs; Reddit, Quora and Ilmi's own logs as sources | [[adr-023-question-bank-in-ilmi]] |
| **Tafsir lives in Ilmi's database; QUL's tafsir is imported here; Muslim Tube takes tafsir from Ilmi** | The operator corrected ADR-022 on 2026-12-17: hadith needs Hadith Translation's correction, checking and media; tafsir needs none of it and exists to derive Ilmi's answers. Supersedes ADR-022's tafsir part. Not built | A corpus Ilmi can replay from an upstream system (raw files become the upstream); one home for source text; licence certainty (QUL tafsirs unconfirmed); Muslim Tube tafsir independent of Ilmi's uptime | [[adr-024-tafsir-lives-in-ilmi]] |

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
