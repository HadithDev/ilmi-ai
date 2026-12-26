---
title: High-level system diagram
updated: 2026-12-26
---

# High-level system diagram

> **Neo4j is retired** ([[adr-012-retire-the-graph]]). Narrations live in Postgres
> (`packages/core/src/corpus/`) and vectors in Qdrant (`packages/core/src/vectors/qdrant.ts`).
> Redrawn 2026-12-12; the previous diagram still showed a graph store and an unbuilt agent.

Dashed boxes are **not built**. See [[roadmap]] for which phase each belongs to.

```mermaid
flowchart TB
  subgraph SRC["Hadith Translation — the source of truth"]
    CORPUS[("Postgres corpus<br/>READ ONLY to us")]
    OUTBOX[("PublicationOutbox")]
    RELAY["relay"]
    CORPUS --> OUTBOX --> RELAY
  end

  Q{{"SQS<br/>DLQ at 5 receives"}}
  RELAY --> Q

  subgraph ILMI["Ilmi AI — deployed, one ECS node"]
    INGEST["apps/ingest"]
    PG[("Postgres<br/>narrations · enrichment output<br/>accounts · conversations")]
    ENRICH["apps/enrich<br/>questions · scenarios · summaries"]
    EMBED["embedding provider<br/>bge-m3 · 1024-dim"]
    QD[("Qdrant<br/>4 collections, one per kind<br/>derived · host path · no backup")]
    SERVER["apps/server<br/>Bun + Hono"]
    ROUTER["router (GLM 5.3 Flash)<br/>chat · general · evidence"]
    RETRIEVE["plan · search · read<br/>meaning + words · gate · rerank · accept"]
    WRITER["judge (DeepSeek V4.1 Flash)<br/>writer (GLM 5.4)<br/>quote check · citation check"]

    Q --> INGEST --> PG
    PG --> ENRICH --> EMBED --> QD
    SERVER --> ROUTER
    ROUTER -->|evidence| RETRIEVE
    QD --> RETRIEVE
    PG -->|hydrate| RETRIEVE
    RETRIEVE --> WRITER --> SERVER
  end

  RUN -.->|"book.sync_completed"| RECON["reconcile + trigger enrichment<br/>not built (A5)"]
  RECON -.-> PG

  WEB["web"] --> SERVER
  TG["telegram"] --> SERVER
  MT["muslimtube"] --> SERVER
  SITE["website · indexable"] -.-> SERVER

  classDef notbuilt stroke-dasharray: 6 4
  class RECON,SITE notbuilt
```

The models named are the live ones. Each has an open fallback from another vendor, the reranker is
`qwen/qwen3-reranker-8b`, and no Claude model is used ([[adr-027-open-models-only]], [[retrieval]]).

## What each boundary guarantees

| Boundary | Guarantee | Enforced by |
|---|---|---|
| Corpus read | Ilmi never writes to Hadith Translation | `SET TRANSACTION READ ONLY` — Postgres refuses, rather than the code promising |
| Outbox + ledger | A row can never show as queued without the outbox holding it | One transaction |
| Relay → SQS | A replay is a no-op | `ON CONFLICT DO NOTHING` on the dedupe key |
| SQS → ingest | A message is deleted only after it is persisted | `DeleteMessageBatch` after the handler resolves |
| Ingest → Postgres | A redelivery writes nothing | Version guard per row |
| Retrieval → answer | A fed or ungradeable narration cannot be cited | Gate on grade, tier and rung before hydration or reranking |
| Answer → reader | No citation to a source not retrieved | Citation validator strips unknown `[n]` markers; a 4+ word quotation absent from the sources triggers one rewrite ([[guardrails]]) |

## Why two stores

Qdrant holds only vectors, which are **derived and disposable** — rebuildable from the enrichment
output stored on each narration in Postgres, so a lost index costs embedding calls and never
enrichment calls. Postgres holds the narrations and the irreplaceable half: accounts, conversations
and feedback, which nobody can reconstruct.

That asymmetry drives the backup strategy. Qdrant would be snapshotted to avoid re-paying the
embedding bill, not to avoid loss; Postgres gets point-in-time recovery. **Qdrant has no backup
today**; S3 snapshots are being set up separately and are not built in this repository
([[known-issues]]). The cluster is a single node, so its host-path volume is also a single point of
failure.

## Portability

| Layer | Portable? |
|---|---|
| Qdrant, Postgres | Yes — both open source and self-hosted |
| Object storage | Yes — S3 API, MinIO on-prem |
| Models | Yes — `bge-m3` is open-weight, so self-hosting keeps stored vectors valid |
| **SQS** | **No — the one lock-in.** Already mitigated: the consumer sits behind a `Transport` port, so NATS or RabbitMQ is a config change |
| ECS task definitions | Containers port; the definitions do not |

## Related
[[system-overview]] · [[knowledge-graph]] · [[guardrails]] · [[ingestion]] · [[enrichment]] · [[retrieval]]
