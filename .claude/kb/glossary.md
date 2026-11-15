---
title: Glossary
updated: 2026-11-15
---

# Glossary

Domain vocabulary first, then system terms. **Use the real words** — this domain has twelve
centuries of precise terminology and a vague paraphrase loses meaning.

## Islamic

| Term | Meaning | In the code |
|---|---|---|
| **matn** | The text of a narration — what was said, as distinct from who transmitted it | `matn_ar` · `matn_en` · `matn_ur` |
| **isnad** | The chain of transmission | `NARRATED_BY`, ordered |
| **sanad** | Synonym for isnad | — |
| **hadith** | A report of the Prophet's ﷺ words, actions or approval. Plural *ahadith* | `Hadith` |
| **kitab** | A "book" within a collection — *The Book of Fasting*. A topical division | `Chapter` |
| **grade** | Authenticity judgement of a narration — sahih, hasan, da'if … | `grade` |
| **sahih** | Sound. ⚠️ In our data this is usually an importer **default**, not a judgement | `gradeAssessed` says which |
| **zaeef / da'if** | Weak | `Grade` enum |
| **tafsir** | Exegesis of the Qur'an, by a named scholar | `TafsirSection` |
| **ayah** | A verse | `Verse` · `verseKey` |
| **surah** | A chapter of the Qur'an | `Surah` |
| **juz** | One of 30 recitation divisions | `Verse.juz` |
| **fiqh** | Jurisprudence — the derived rulings | `topicPath` |
| **madhhab** | A school of law (Hanafi, Maliki, Shafi'i, Hanbali) | ⚠️ **not modelled** |
| **fatwa** | A binding ruling. **Ilmi does not issue these** | [[guardrails]] |
| **falsafa** | Islamic philosophy | rung `reasoned` |
| **kalam** | Theology, dialectical | rung `reasoned` |
| **qawwam** | Qur'an 4:34 — a husband's responsibility. A worked example of a question only scripture answers | — |
| **naskh** | Abrogation — one ruling superseding another. **Scholar-signed upstream only** | `ABROGATES` |

## System

| Term | Meaning |
|---|---|
| **rung** | What *kind* of claim — revelation · transmitted · interpretation · reasoned · derived |
| **tier** | Where it came from — `sovereign` (citable) or `fed` (a lead) |
| **path tier** | The minimum tier over every node and edge traversed. One fed hop makes a chain uncitable |
| **verification** | Who checked the *text* — `ai_checked` or `human_verified`. Per language |
| **gradeAssessed** | Whether `grade` is a judgement or an unset default |
| **sovereign** | Held in our own database, from a source we vouch for |
| **fed** | Web-sourced or model-derived. Never evidence |
| **VectorKind** | `matn` · `question` · `scenario` · `summary` — the four texts that get their own vector |
| **enrichment** | The offline pass that generates questions, scenarios and summaries per item |
| **the gold set** | Questions paired with what should answer them. The only thing that makes a retrieval change measurable |
| **outbox** | Upstream's transactional publication ledger. The source of truth for what was published |
| **IlmiSyncState** | Current sync state per translation. A projection of the outbox, for the dashboard |
| **PROCESSED** | Upstream's terminal stage — the AI checker confirmed the text. **Not** a human sign-off |

## Related

[[system-overview]] · [[knowledge-graph]]
