---
title: Running it locally
updated: 2026-11-18
---

# Local development

> **⚠️ Neo4j is retired.** Narrations live in Postgres (`packages/core/src/corpus/`) and vectors in
> Qdrant (`packages/core/src/vectors/qdrant.ts`). The graph package has been deleted. Anything
> below describing Cypher, bolt, `:Hadith` nodes or `NEO4J_*` configuration is a record of how this
> used to work, not of how it works. See [[adr-012-retire-the-graph]].

```bash
bun install
docker compose up -d          # postgres 5433 · neo4j 7474/7687 · redis 6380 · localstack 4566
bun run typecheck
bun test
bun run dev                   # server on :3000
```

Nothing connects at boot, so dummy values are enough to exercise routes. Real values are needed
only to touch a store.

## Environment

| Variable | Needed for | Note |
|---|---|---|
| `NEO4J_URI` · `NEO4J_USER` · `NEO4J_PASSWORD` | anything touching the corpus | `bolt://localhost:7687` locally |
| `DATABASE_URL` | conversations | `postgres://ilmi:…@localhost:5433/ilmi` |
| `ANTHROPIC_API_KEY` | **boot, always** | Required by config and never used by the ingest worker. See [[adr-008-provider-port]] |
| `OPENROUTER_API_KEY` | chat + embeddings | **Nothing reads it yet.** Phase A3 |
| `QUEUE_DRIVER` | ingest | `sqs` (default) or `bullmq` for local iteration without an emulator |
| `SQS_QUEUE_URL` | ingest when driver is sqs | Boot fails loudly without it — deliberate |
| `UPSTREAM_DATABASE_URL` | the bootstrap seeder only | Read-only connection to the Hadith Translation database |

## Seeding the graph from production

The bootstrap path reads upstream directly and pushes through the **same** `handleEvent` the queue
consumer uses, so a successful run is evidence about the deployed worker rather than about a script.

```bash
# validates every payload against the contract, writes nothing, needs no Neo4j
UPSTREAM_DATABASE_URL=… bun run apps/ingest/src/bootstrap/run.ts --dry-run

# seed, in dependency order — quran before tafsir, hadith before links
UPSTREAM_DATABASE_URL=… bun run apps/ingest/src/bootstrap/run.ts --only quran,hadith
```

Reaching production upstream needs a tunnel from the Hadith Translation repository:

```bash
# 5433 is taken by the ilmi-postgres container, so override the port
HADITH_TUNNEL_PORT=5439 ./scripts/ops/db-tunnel.sh hadith
```

⚠️ RDS refuses unencrypted connections, and through a tunnel the certificate names the RDS endpoint
rather than localhost — so TLS is `require` for loopback and fully verified elsewhere. The
connection opens `default_transaction_read_only`.

## Ordering matters

**quran → hadith → tafsir → links.** Tafsir attaches to a verse and a link needs both endpoints;
out of order they are `held` rather than applied. `held` is a normal outcome, not an error — see
[[ingestion]].

## Gotchas

- **Port 5433** is the `ilmi-postgres` container, not a tunnel. Use 5439 for the upstream tunnel.
- **Neo4j rebuilds a full-text index asynchronously.** A query immediately after `applySchema`
  can return 0 rows while the index catches up. Wait a few seconds before concluding anything.
- **`bun test` needs no stack.** `schema.test.ts` is deliberately database-free so it cannot be
  skipped on a day the containers are down.

## Related
[[ingestion]] · [[runbooks]] · [[adr-003-bun-and-hono]]
