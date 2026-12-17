---
title: Enrichment and embeddings
updated: 2026-12-17
---

# Enrichment and embeddings

> **Status: built and exercised** (2026-11-17). `apps/enrich` enriches, embeds and writes.
> Measured: **29 vectors per narration**, all four kinds indexed.

## Verified end to end

A real question carrying none of the narration's vocabulary — *"we just had a baby boy
alhamdulillah, is there anything we are supposed to do for him?"*, against narrations about
*'aqiqah* — retrieved the right one first from **every** index:

| index | top score |
|---|---|
| **question** | **0.8868** |
| scenario | 0.8496 |
| summary | 0.8019 |
| matn | 0.7619 |

The generated question beats the matn by **0.125**. Note what the questions look like for one
narration: *"What should we do when a boy is born?"* · *"Is there something we should offer when a
newborn baby boy arrives?"* · *"How do we welcome a newborn son Islamically?"* — the last one is a
person who does not know the word *'aqiqah* and still lands on it. That is the gap closing.

⚠️ **Each vector kind needs its OWN LABEL**, not just its own index name. Four indexes declared
`FOR (e:Embedding) ON (e.vector)` silently collapse to one — Neo4j permits a single index per
label-and-property pair and skips the rest without error. See [[knowledge-graph]].

## The problem it exists to solve

Someone types: *"I rinsed my mouth for wudu and swallowed some water by accident — is my fast
broken?"*

The narration that resolves it is about **forgetting** while fasting. The two texts share no content
words — not in Arabic, not in the English translation. Embedding the matn and searching it with that
question ranks the right narration low or misses it.

This is the vocabulary gap, and it is why the system needs more than a vector store. **The fix is
not a better embedding model; it is embedding something other than the matn.**

## What enrichment produces

One model call per item, covering all three languages at once. Output validated against
`EnrichmentOutput` — the same schema is handed to the model as its structured-output schema, so
"what we asked for" and "what we accept" cannot drift.

| Field | Becomes | Why |
|---|---|---|
| `answersQuestions` | `question` vectors | **The one that closes the gap.** The questions this text answers, phrased as a person would ask |
| `scenarios` | `scenario` vectors + `Scenario` nodes | What situational questions match on |
| `summary` | `summary` vector | Broad topical queries |
| `concepts` | `Concept` nodes, salience-weighted | So a passing mention does not compete with the subject |
| `issue`, `topicPath` | `Topic` placement | The curated fiqh hierarchy |
| `quranRefs` | candidate `REFERENCES_VERSE` | **Derived** — a hint, never a citable edge |
| `corroborationHints` | hints only | Carries **no** claim about which text governs. Abrogation is a scholar's judgement and arrives signed off |

## Vector kinds

`VectorKind` = `matn` · `question` · `scenario` · `summary`. Multiple vectors per item, all
resolving to the same node, so any angle of approach finds it.

Stored as `(:Hadith)-[:HAS_EMBEDDING]->(:Embedding { kind, language, vector, text })` — a node
rather than a property because an item has ~30 of them and Neo4j indexes one property per index.
`text` is retained so an index can be rebuilt without re-running enrichment.

## Enrichment depth scales inversely with corpus size

**The constraint that shapes the whole design.** See [[adr-009-corpus-enrichment-profiles]].

| Corpus | Items | Profile | Vectors |
|---|---|---|---|
| Hadith | ≤ 300,000 | full — questions, scenarios, summary | ~9M · ~36 GB |
| Books | ~8,500 × ~1,000 passages | **chunk + embed own text only** | ~8.5M · ~34 GB |

Full enrichment on books would be ~255M vectors, around a terabyte. It is also unnecessary: a
book's prose is already much closer to how a person writes than a 7th-century matn is, so the
vocabulary gap is far narrower.

## The vocabulary gap, measured

Verified live 2026-11-15 with `bge-m3`. The user's sentence —
*"I swallowed water while rinsing my mouth for wudu, is my fast broken?"* — against four stored
texts:

| stored text | cosine |
|---|---|
| **generated question** — "What if I ate or drank by mistake while fasting?" | **0.649** |
| matn, English | 0.535 |
| matn, Arabic | 0.471 |
| an unrelated hadith | 0.328 |

The generated question beats the English matn by 0.11 and the Arabic by 0.18 — **about a fifth of
the usable similarity range on a real question.** That is the whole argument for multi-vector,
with a number against it rather than an assertion.

Note also that the Arabic matn (0.471) still beats an unrelated English hadith (0.328), which is
the cross-lingual property working: one shared space, not three.

## Model and provider

| Job | Model | Why |
|---|---|---|
| Embeddings | `baai/bge-m3` via OpenRouter — **verified live**, $0.01/M tokens | 1024-dim (confirmed against the declared constant by a real call, not the docs), 8192-token, 100+ languages with focused tuning on 30 including Urdu. **One shared space for ar + ur + en**, so an Urdu question matches an Arabic matn. Open-weight, so self-hosting later keeps every stored vector valid |
| Enrichment | `claude-haiku-4.5:batch`, or `qwen3-235b` if it holds the schema | Fixed schema, no reasoning, no latency requirement — the cheapest model that reliably holds the schema wins. Batch halves the price |

**Never mix vectors from different models in one index.** Cosine distance between them is
meaningless. Upstream already holds 768-dim verse embeddings from an unknown model; they are
deliberately **not** imported for this reason.

## Versioning and re-derivation

`StoredEnrichment` carries `enrichmentVersion` and `model`. When either changes the corpus is
**re-derived, not patched** — cheap, because the raw payloads are retained and the graph is
rebuildable. `upsertTranslationBatch` takes a `force` option for exactly this; the version guard
otherwise discards a replay at the same version, which silently makes a deliberate re-derivation a
no-op.

## When it runs

**Continuously, as the ECS service `ilmi-enrich`** (`ENRICH_LOOP_SECONDS`). Each pass picks up
every narration whose `enrichment_version` is not current, as long as none of its languages changed
in the last `ENRICH_SETTLE_SECONDS` (600 by default). That covers both new arrivals and corrections:
applying a newer version upstream clears the marker (`corpus/upsert.ts`), and the pass clears the
old vectors before writing new ones. See [[adr-025-continuous-enrichment]], which superseded the
book-scoped trigger in [[adr-010-book-scoped-enrichment]].

Without `ENRICH_LOOP_SECONDS` the worker makes one pass and exits. Use that for a scoped one-off
(`ENRICH_COLLECTION`, `ENRICH_CHAPTER`, `ENRICH_LIMIT`).

⚠️ **A bulk re-sync upstream is a bulk enrichment bill**, because nothing waits for a person before
enriching it.

## Related

[[knowledge-graph]] · [[retrieval]] · [[ingestion]] · [[adr-009-corpus-enrichment-profiles]]
