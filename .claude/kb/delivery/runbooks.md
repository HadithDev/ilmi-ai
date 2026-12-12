---
title: Runbooks
updated: 2026-12-12
---

# Runbooks

## Sync one book from Hadith Translation

The intended flow, once Phase A6 lands. Until then the bootstrap seeder in [[local-dev]] is the
only working path.

1. **Check what is outstanding.** The per-book summary reports `syncable`, `synced`, `stale`,
   `never`, `queued`, `failed` and `humanVerified`.
2. **Dry run first.** Validates every payload against the contract and writes nothing. Worth doing
   on any book nobody has synced before.
3. **Enqueue.** Nothing leaves the building — the relay is the irreversible step, so a backfill can
   be staged in full and released at a controlled rate.
4. **Run the relay** with a rate limit. **`--rate` is consumer protection, not ours:** Ilmi runs a
   model per narration, and an unthrottled release of 21,000 rows will exhaust its provider quota.
   Start at 10–20 msg/s.
5. **Watch the ledger.** `synced` should climb; `failed` should not.

⚠️ **`stale` and `never` mean different things.** `never` is work not yet started. `stale` is text
that changed after it was published and is **actively wrong downstream**.

## Rebuild the graph from scratch

The graph is derived and disposable, so this is routine rather than recovery.

```bash
# wipe
MATCH (n) DETACH DELETE n

# reseed in dependency order
UPSTREAM_DATABASE_URL=… bun run apps/ingest/src/bootstrap/run.ts --only quran,hadith,tafsir,links
```

Then re-enrich. Note that `applySchema` runs at worker boot and repairs full-text index drift.

## Force a re-derivation

When a property is added to the projection or enrichment changes, every event arrives at the
version already applied and **the version guard discards all of them** — a replay silently does
nothing.

`upsertTranslationBatch(graph, events, { force: true })` bypasses the guard. Deliberately not the
default: a caller has to say it meant to overwrite. Versions are still written, so a forced pass
leaves the graph in the same state a fresh load would.

## Diagnose "retrieval returns nothing"

Work down this list before suspecting the data. Every item here has actually happened.

1. **Are there any `Embedding` nodes?** `MATCH (e:Embedding) RETURN count(e)`. If zero, semantic
   retrieval is absent, not broken.
2. **Does the full-text index cover properties that exist?**
   `SHOW INDEXES YIELD name, properties WHERE type = 'FULLTEXT'` and compare against what `upsert.ts`
   writes. An index over absent properties reports **ONLINE at 100%** and returns no rows.
3. **Did the index finish rebuilding?** It is asynchronous. Wait, then retry.
4. **Is the grade filter excluding everything?** It should exclude nothing today — if it excludes
   anything, something changed.
5. **Is the tier gate rejecting the path?** One fed hop makes a whole chain uncitable, by design.

## Diagnose "the queue is full / messages are dead-lettering"

1. **Read the DLQ.** The payload says which event type and which id.
2. **Validate it against the contract** — `InboundEvent.safeParse`. A schema mismatch is the common
   cause after a contract change.
3. **Check for a missing Cypher parameter.** The bolt driver drops `undefined` map entries rather
   than sending null, and Neo4j then rejects the statement. `?? null` everywhere.
4. **Was it `held` rather than failed?** A verse-hadith link whose hadith is not yet ingested is
   held, which is correct and not an error.

## Backups

| What | Why | How |
|---|---|---|
| **Raw event archive** | The master copy on this side of the boundary; makes every healing loop possible | Object storage, versioned |
| **Postgres** — conversations, feedback | **Irreplaceable.** Nobody can reconstruct what was asked or answered | Point-in-time recovery |
| **Neo4j** | Snapshots to avoid re-paying the embedding bill, **not** to avoid loss | Periodic snapshot |
| **The gold set** | Small, slow to produce, and the only thing that says whether anything works | Version control, not a database |
| **Source code** | Off-GitHub copy if the repository or account is lost | Weekly zip + git bundle to S3 — see below |

### Weekly source-code backup

`.github/workflows/source-backup.yml` runs every Saturday at 20:00 UTC, and on manual dispatch. It
uploads a zip of `main` and a git bundle (every branch and tag) to
`s3://hadith-dr-backups-307299358414/source/latest/<repo>.{zip,bundle}`, overwriting the previous
week's. The Sunday backup task folds these into the weekly downloadable zip.

Auth is GitHub OIDC into the IAM role `hadith-backup-github`, which may only write under `source/`.
No keys are stored anywhere. **The role trusts only `refs/heads/main`**: the job is skipped on any
other ref, and the role would refuse it anyway. Rename the default branch and the backup stops.

The same file lives in all five HadithDev repositories. Change it in all of them together, because
the bucket and role names must match the backup infrastructure.

## Related
[[local-dev]] · [[ingestion]] · [[known-issues]]

## Reach the deployed Postgres, or make an account

There is no sign-up route, so an operator creates accounts. The database is private to the VPC, so
both need the upstream tunnel:

```
cd ../hadith_collection_backend && ./scripts/ops/db-tunnel.sh hadith
```

That forwards `localhost:5433` to `hadith-prod-pg`. Ilmi's own database is `ilmi` on the **same**
instance, so the same tunnel reaches it.

**`DB_TUNNEL=1` is required.** `createDb` treats loopback as a local container and disables TLS,
reasoning that a loopback socket cannot cross a network. Through a tunnel the far end is RDS, which
has no non-TLS rule for the bastion's address — so without it you get `28000 ClientAuthentication`
**on the first query, not at connect**, because the pool is lazy. It reads exactly like a wrong
password.

```
DB_TUNNEL=1 DATABASE_URL='postgres://root:<pw>@localhost:5433/ilmi' \
  bun run scripts/create-account.ts someone@example.com
```

The password is generated and printed once. `ILMI_PASSWORD` sets your own (16 chars minimum);
`ILMI_RESET=1` rotates an existing account's, which is opt-in because the interface has **no
password-change route** — without it a generated password is permanent. A reset leaves existing
sessions valid: sessions are rows, not derived from the password.
