---
title: Runbooks
updated: 2026-12-26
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

## Compare models side by side

Run before changing any `MODEL_*` default ([[adr-018-open-models-per-job]]). The workflow
`.github/workflows/compare-models.yml` (`workflow_dispatch`) runs `dist/compare-models.js`, built
into the image by `infra/docker/Dockerfile`, as a **one-off ECS task** on the live `ilmi-server` task
definition with only the command and the candidate models overridden, so it sees the same secrets,
network and corpus as the service. It then prints the task's CloudWatch log stream into the Actions
log. Read-only against the database; nothing is persisted. `compare` spends model credit.

```
gh workflow run compare-models.yml -f mode=list
gh workflow run compare-models.yml -f mode=compare \
  -f generation=<id> -f route=<id> -f quick=<id> -f plan=<id> -f reflection=<id>
gh workflow run compare-models.yml -f mode=search
```

Or Actions, "Compare models", Run workflow. Blank candidate inputs keep the live model for that job.

Without a person at the Actions tab, change `.github/compare-request.json` (same fields: `mode`,
`route`, `quick`, `plan`, `reflection`, `generation`) and merge it to `main`: a push touching that file
starts the workflow. This path exists because an automation token cannot call
`workflow_dispatch` (403 "Resource not accessible by integration"). Model ids are checked against
`^[A-Za-z0-9._:/-]*$` before use.

The workflow reads the task's output from CloudWatch, so `githubActionsDeployRole` needs
`logs:GetLogEvents` on `/ecs/ilmi-server`. The first compare run (2026-12-12, task
`41bf76140ef245ff83550f1db922e327`) finished but its output could not be read because the role
lacked it. Add `"task": "<id>"` to the request file to re-print an earlier run's output without
running, and paying for, the questions again. ECS forgets a stopped task after about an hour, so a
re-print shows the log but not the exit code.

| `mode` | Prints | Cost |
|---|---|---|
| `list` | OpenRouter's catalogue for open-weight families only (DeepSeek, Kimi, GLM, Qwen, MiniMax, Mistral, Xiaomi, StepFun, Nemotron, Gemma, gpt-oss): exact ids, prices, structured-output support. Use it to pick ids and to check the unverified price claims | free |
| `search` | 41 questions through the old search and the new one ([[adr-028-plan-search-read]]), scored on whether a well-known narration was found, matched by words in its text rather than by number, plus two questions the library does not cover. Each case prints what was planned, found and accepted. Candidate `plan` and `reflection` models, or `effort` (`none` turns thinking off for both steps), are tried as another run when given. Prints the middle, slow (p90) and slowest time for each | under a dollar, estimated |
| `compare` | 30 questions (6 chat, 6 general, 18 evidence including Urdu and Arabic, 4 detailed) through the full agent on the live models (the task's `MODEL_*`, else the defaults) and again with the candidates layered on top ([[adr-027-open-models-only]]). Each answer, then a summary: cost per answer (priced per model from the catalogue), latency, routing accuracy against the expected route, answers with unverified quotes, errors, cost by job | about 60 answers |
| `compare-ur-ar` | The same over about 20 Urdu and Arabic questions, where the writers slip ([[adr-030-clean-urdu-and-arabic]]). Also prints what the first draft got wrong and whether the repair fixed it | about 40 answers |

How to read it: routing accuracy and quote failures decide whether a candidate is safe; cost and
latency decide whether it is worth it; the printed answers, read by a person who reads Urdu and
Arabic, decide quality, which the summary cannot. The expected routes are the first labelled routing
set we have and are small ([[known-issues]]). Concurrency group `compare-models`, so two runs queue.
Not built: storing results, or a baseline to diff against. Write-ups: `eval/reports/`.

## Harvest the question bank

Collects what Muslims ask on Islam Stack Exchange and the configured Hugging Face datasets, clusters
it and rewrites the ranking ([[question-bank]]). A one-off ECS task on the deployed `ilmi-server`
image, like the model comparison; the output (per-source counts, the joins nearest the threshold,
the top of the ranking) prints in the workflow log.

Start it by committing a change to `.github/harvest-request.json` on `main`:

```json
{ "limit": "", "threshold": "", "datasets": "", "top": "200" }
```

Blank keeps the default (20,000 per source, 0.85, `minhalvp/islamqa`, 200). Or Actions, "Harvest
questions", Run workflow. Each run replaces the clusters; questions are upserted, so re-running is
safe. Cost: under a cent of embeddings.

⚠️ **Never in the same merge as a change to the harvest code.** The request file triggers the
harvest at once, in parallel with the deploy that builds `dist/harvest-questions.js`, so it would run
the previous image. Merge the code, wait for the deploy, then change the request file.

## Change the model for a step

Which model answers each step is `infra/ecs/models.json` ([[adr-019-glm-writer-and-models-in-repo]]),
applied to the `ilmi-server` task definition by the deploy. Do not edit `MODEL_*` in the console: the
file overwrites it at the next deploy.

1. **Compare first**, as in [[#Compare models side by side]]. Do not switch on price alone.
2. Edit the field for `route`, `quick`, `reflection` or `generation` in `infra/ecs/models.json`. An
   empty string `""` puts that step back on its default in `JOB_CONFIG` (the variable is removed, not blanked,
   because `env.ts` rejects an empty `MODEL_*` at boot).
3. Merge to `main`; every push to `main` deploys.
4. Open the deploy log, Register task definitions step, and check the printed `MODEL_*=` lines are
   what you meant. A step missing from the list is on its default.

Rollback is the same edit and merge. Current values: [[retrieval]], "Models per step".
