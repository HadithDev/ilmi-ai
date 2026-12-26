---
title: Roadmap — the phases, and what not to build yet
updated: 2026-12-26
---

# Roadmap

**This note is the plan of record.** If a change does not serve the current phase, it does not go
in — raise it instead and it gets scheduled. If the plan itself changes, this note changes in the
same commit, and a significant change gets an ADR.

The phases are ordered by dependency, not by appetite. Each one ends in something that can be
demonstrated.

---

## Phase A — make one book usable end to end

**Goal:** an operator picks Sahih Bukhari in the Hadith Translation dashboard, presses sync, and
some minutes later Ilmi can find any of its narrations from an everyday sentence.

| | Task | Done when |
|---|---|---|
| ~~**A1**~~ | ~~Source registry~~ — **done** `9d1f` | ✅ `SourceId` + `SOURCES` registry with a per-source review posture. Existing producer payloads still validate; an unknown source is refused. [[adr-006-source-registry]] |
| ~~**A2**~~ | ~~Citation union~~ — **done** | ✅ `Citation` is a discriminated union over hadith · verse · tafsir. Attribution is non-optional on tafsir; `gradeAssessed` is required on hadith; a rung cannot be mismatched to a kind. UI renders all three. No `passage` variant yet — adding a union member is cheap and books are unscoped. [[adr-007-citation-union]] |
| ~~**A3**~~ | ~~Provider port~~ — **done** | ✅ `createModelClient` switches on `LLM_PROVIDER`, defaulting to OpenRouter; `EmbeddingProvider` port with a `bge-m3` adapter. Verified live: 1024 dims matching the declared constant, $0.01/M tokens, and chat working on both the haiku and opus jobs. Since 2026-12-26 OpenRouter is the only provider and no Claude model is used. [[adr-008-provider-port]] · [[adr-027-open-models-only]] |
| ~~**A4**~~ | ~~`apps/enrich`~~ — **done** | ✅ 29 vectors per narration, all four kinds. Measured on a real question with none of the matn's vocabulary: question index 0.887, scenario 0.850, summary 0.802, matn 0.762 — the generated question beats the matn by 0.125. [[enrichment]] · [[adr-009-corpus-enrichment-profiles]] |
| **A5** | `book.sync_completed` event → reconcile + trigger enrichment | Ilmi knows a book finished, and can say what it did not receive. [[adr-010-book-scoped-enrichment]] |
| **A6** | Sync API + dashboard module in Hadith Translation; set `PUBLICATION_ILMI_QUEUE_URL` | A book can be synced from a UI rather than a script |
| ~~**A7**~~ | ~~Deploy Ilmi~~ — **done** (inferred from the live deployments of 2026-12-12; Neo4j has since been retired, [[adr-012-retire-the-graph]]) | ✅ The pipeline runs in AWS on one ECS node. Open: Qdrant has no backup ([[known-issues]]) |

~~**A1 and A2 are the real gate.**~~ **Both landed 2026-11-15.** The reasoning, kept because it applies to every future contract change: Both are contract changes that get rapidly more expensive: A1
while one source exists is an enum change, and after four corpora depend on the shape it is a
migration across every writer. A2 while no retrieval exists is a type change, and afterwards it is
a rewrite of retrieval, the agent and the UI.

A6 and A7 are operational and can proceed in parallel with anything.

---

## Phase B — answer a question

**Goal:** `POST /v1/ask` returns a grounded, cited answer, and the quality of it is measured rather
than asserted.

| | Task | Done when |
|---|---|---|
| **B1** | Gold set — 50 questions, three languages, each paired with what should answer it. Candidate questions now come from the [[question-bank]] (built 2026-12-17); pairing them with sources still needs a qualified reviewer | A recall number means something. [[evaluation]] |
| **B2** | Hybrid retrieval — vector per kind, full-text, kitab traversal, rank fusion, tier gate — **built 2026-12-26 ([[adr-028-plan-search-read]]), exit test waits on B1** | hit rate > 0.85 on B1 · tier leakage zero |
| ~~**B3**~~ | ~~The agent~~ — **done, unmeasured** | ✅ Router (chat / general / evidence), query rewriting, conversation history, concise and detailed depth with reflection rounds and traversal on detailed, a second search for a `partial` concise answer, a quotation check with one rewrite, and per-job model overrides with a side-by-side comparison workflow ([[adr-017-route-before-retrieving]] · [[adr-018-open-models-per-job]] · [[retrieval]]). Built and deployed 2026-12-12. Models switched 2026-12-13: GLM 5.4 writes, open deciders, set in `infra/ecs/models.json` ([[adr-019-glm-writer-and-models-in-repo]]). 2026-12-26: open models only, fallbacks included, open reranker ([[adr-027-open-models-only]]); a comparison of newer open models is planned. Originally compared on 30 questions by reading, not a gold set. ❌ Still unmeasured: none of it has been scored against a gold set, and the router has no labelled routes (B1) |
| **B4** | Load the isnad — 2,875 narrators and 34,153 links already scraped | A narration shows its chain; narrator traversal works |
| **B5** | Research mode — saved runs with a corpus watermark | A citation can be re-verified against the corpus state that produced it |

**B1 must start before B2**, and it depends on a person rather than on code. Without it every
retrieval change afterwards is unmeasured — and the metric currently *rewards* an empty expectation
list, so today's baseline is a perfect score over nothing. Fix that first; see [[known-issues]].

---

## Phase C — books, and the thing that beats a bigger index

**Goal:** the corpus grows past hadith, and a disagreement becomes something you can query.

| | Task | Done when |
|---|---|---|
| **C1** | Book corpus model — Book, Author, Edition, Passage with page-exact addressing | A book citation names a page a researcher can open |
| **C2** | **Positions as first-class objects** — `Issue`, `Position`, `HELD_BY` a school or scholar | "What do the four schools say about X" is a query, not a hope |
| **C3** | Review path for books | A book's provenance and review state are explicit, not assumed |
| **C4** | Tafsir corpus owned here — ~~table and QUL importer~~ **built 2026-12-26** ([[tafsir]], [[adr-026-tafsir-import-append-only]]); still to do: raw files in object storage, author per edition, one-off copy of Hadith Translation's 15 editions, retrieval over tafsir | Ilmi cites a named mufassir's section; Muslim Tube could read tafsir from Ilmi. [[adr-024-tafsir-lives-in-ilmi]] |

**C2 is the one worth thinking about early even though it is built last**, because what it needs
from the data may change what enrichment should extract — and re-enriching is cheap only while the
corpus is small.

---

## Phase B′ — Muslim Tube asks the questions

**Added 2026-12-12 at the operator's direction, and it jumps the queue**: Muslim Tube is the first
product with real users, so it is where answer quality gets its first honest test. It does not wait
for B1/B2 — it is the thing that will make B1 worth doing, because the gold set should be built
from questions people actually asked.

| | Task | Done when |
|---|---|---|
| ~~**M1**~~ | ~~Conversation ownership~~ — **done 2026-12-12** | ✅ `ConversationOwner` + `ownedBy` is the only way to scope a conversation query. Fixes a live cross-user append in `resolveConversation`. [[adr-013-external-channel-subjects]] |
| ~~**M2**~~ | ~~`channels/muslimtube.ts` + `external_subject`~~ — **done** | ✅ Service key + `X-Ilmi-Subject`. Ask, stream, history, feedback, status. [[channels]] |
| ~~**M3**~~ | ~~Daily token allowance~~ — **done** | ✅ Usage reported by both adapters, stored per message, summed since UTC midnight. 429 carries the numbers. [[adr-014-token-allowance]] |
| **M4** | Deploy: `MUSLIMTUBE_CHANNEL_KEY` in Secrets Manager, migration 0005 applied, Muslim Tube's `ILMI_ACCESS` switched on | A Muslim Tube user can ask a question and read their own history back |
| ~~**M5**~~ | ~~Telegram as a public channel~~ — **done 2026-12-12** | ✅ Anyone in a private chat, per-user allowance plus a channel ceiling, answered out of band through the Bot API. Live once the task definition carries the keys and `setWebhook` is run. [[adr-015-telegram-public-bot]] |

**M3 has an unkept promise in it.** The refusal tells a user to upgrade, and there is nothing to
upgrade to. That is the operator's call, not an engineering one — it is in the open questions in
[[decision-register]].

## Deliberately not now

Stating these so they are not re-litigated every session, and so an agent does not helpfully build
one.

| Not now | Why | Revisit when |
|---|---|---|
| Web search / "fed" data | The sovereign corpus is not yet usable; adding an unciteable second source first inverts the value | After Phase B |
| ~~Telegram and mobile clients~~ | **Superseded.** The server answers now, and Muslim Tube is a channel — see Phase B′ and [[channels]] | — |
| Falsafa corpus | Contested epistemics need `reasoned`-rung handling and the position model | After C2 |
| Self-healing beyond reconciliation | A5's reconcile is the cheap 80%; the rest needs an eval baseline to detect drift against | After B1 |
| Multi-region, read replicas, caching layers | No traffic yet. Premature | After launch |
| Scholar console / review UI in Ilmi | All review stays upstream by design | [[adr-001-read-only-consumer]] |

---

## Sequencing with the operator

Ingestion is **manual and one book at a time**, by instruction. The operator triggers a book from
their machine; enrichment and embedding run in deployed Ilmi. That makes the book the natural batch
boundary for enrichment — see [[adr-010-book-scoped-enrichment]].

Order of books is the operator's call. Bukhari first is the sensible default: largest, trilingual,
and the most human-signed-off of the collections.
