---
title: High-level system diagram
updated: 2026-11-18
---

# High-level system diagram

> **⚠️ Neo4j is retired.** Narrations live in Postgres (`packages/core/src/corpus/`) and vectors in
> Qdrant (`packages/core/src/vectors/qdrant.ts`). The graph package has been deleted. Anything
> below describing Cypher, bolt, `:Hadith` nodes or `NEO4J_*` configuration is a record of how this
> used to work, not of how it works. See [[adr-012-retire-the-graph]].

Dashed boxes are **not built**. See [[roadmap]] for which phase each belongs to.

```mermaid
flowchart TB
  subgraph SRC["Hadith Translation — the source of truth"]
    CORPUS[("Postgres corpus<br/>662k translations<br/>READ ONLY to us")]
    RUN["IlmiSyncRun<br/>one book, keyset cursor"]
    OUTBOX[("PublicationOutbox<br/>+ IlmiSyncState")]
    RELAY["relay<br/>FOR UPDATE SKIP LOCKED"]
    CORPUS -->|"SET TRANSACTION READ ONLY"| RUN
    RUN -->|"one transaction"| OUTBOX
    OUTBOX --> RELAY
  end

  Q{{"SQS<br/>DLQ at 5 receives"}}
  RELAY -->|"SendMessageBatch"| Q
  RELAY -.->|"onDispatched hook"| OUTBOX

  subgraph ILMI["Ilmi AI — deployed"]
    INGEST["apps/ingest<br/>zod → batched UNWIND<br/>3,276 events/sec"]
    ENRICH["apps/enrich<br/>questions · scenarios · summaries"]
    EMBED["embedding provider<br/>bge-m3 · 1024-dim"]
    GRAPH[("Neo4j<br/>graph + vectors<br/>derived, disposable")]
    PG[("Postgres<br/>accounts · conversations<br/>THE IRREPLACEABLE HALF")]
    SERVER["apps/server<br/>Bun + Hono"]
    RETRIEVE["retrieval<br/>vector + full-text + traversal"]
    AGENT["the agent<br/>plan → retrieve → reflect → generate"]

    Q -->|"long poll 20s"| INGEST
    INGEST --> GRAPH
    ENRICH --> EMBED
    EMBED --> GRAPH
    GRAPH --> RETRIEVE
    RETRIEVE --> AGENT
    AGENT --> SERVER
    SERVER --> PG
  end

  RUN -.->|"book.sync_completed"| ENRICH
  RUN -.->|"book.sync_completed"| RECON["reconcile<br/>did I get what you sent?"]
  RECON -.-> GRAPH

  WEB["web · chat SPA"] --> SERVER
  SITE["website · indexable"] --> SERVER
  TG["telegram · mobile"] -.-> SERVER

  classDef notbuilt stroke-dasharray: 6 4
  class ENRICH,EMBED,RETRIEVE,AGENT,RECON,TG notbuilt
```

## What each boundary guarantees

| Boundary | Guarantee | Enforced by |
|---|---|---|
| Corpus read | Ilmi never writes to Hadith Translation | `SET TRANSACTION READ ONLY` — Postgres refuses, rather than the code promising |
| Outbox + ledger | A row can never show as queued without the outbox holding it | One transaction |
| Relay → SQS | A replay is a no-op | `ON CONFLICT DO NOTHING` on the dedupe key |
| SQS → ingest | A message is deleted only after it is persisted | `DeleteMessageBatch` after the handler resolves |
| Ingest → graph | A redelivery writes nothing | Version guard per row, on the node |
| Retrieval → answer | A fed path cannot be cited | Path tier = min over every hop |
| Answer → reader | No citation to a source not retrieved | Citation validator rejects and retries |

## Why two stores

Neo4j holds the corpus, which is **derived and disposable** — rebuildable by replaying the sources.
Postgres holds accounts, conversations and feedback, which are **irreplaceable**: nobody can
reconstruct what a person asked or what they were told.

That asymmetry drives the backup strategy. The graph gets snapshots to avoid re-paying the
embedding bill, not to avoid loss. Postgres gets point-in-time recovery.

## Portability

| Layer | Portable? |
|---|---|
| Neo4j Community, Postgres | Yes — GPLv3 / PostgreSQL licence, vector search confirmed on Community |
| Object storage | Yes — S3 API, MinIO on-prem |
| Models | Yes — `bge-m3` is open-weight, so self-hosting keeps stored vectors valid |
| **SQS** | **No — the one lock-in.** Already mitigated: the consumer sits behind a `Transport` port, so NATS or RabbitMQ is a config change |
| ECS task definitions | Containers port; the definitions do not |

## Related
[[system-overview]] · [[knowledge-graph]] · [[ingestion]] · [[enrichment]] · [[retrieval]]
