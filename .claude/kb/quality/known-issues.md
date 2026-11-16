---
title: Known issues
updated: 2026-11-17
---

# Known issues

Skim before proposing a change. Several are traps where the obvious fix breaks something else.

Severity: **critical** blocks correctness of answers · **high** blocks a phase · **medium** real but
worked around · **low** cosmetic or deferred.

## Critical

### The authenticity gate filters nothing
`gradeAssessed` is true for **1 of 12,367** nodes. Upstream's `status` column defaults to `sahih`
and nothing writes it after import; neither publishable book had a grading column in its source. So
`RETRIEVAL_GRADE_FILTER = ["sahih"]` excludes nothing. The *second* half is now fixed —
`Citation` requires `gradeAssessed` and the UI renders "grading not assessed" instead of a bare
grade ([[adr-007-citation-union]]) — so a reader is no longer misled. The underlying gap remains:
nothing has actually graded the corpus.
Darussalam gradings are available from sunnah.com for both books but need a richer `Grade` enum in
*both* repositories.

### Nothing can represent a disagreement
`GROUNDING_RULES` rule 4 instructs the model never to flatten a disagreement. There is no
`Position`, `Madhhab` or `Issue` node, so the agent can comply only when retrieved texts disagree
visibly in their own wording. For fiqh across four madhahib, mostly they will not. Phase C2.

## High

### The gold set scores 1.000 over nothing
Four placeholder entries with empty expectation lists, and `recallAtK` **rewards** an empty `must`.
So Phase B's baseline is a perfect score by construction — the worst possible starting point for a
metric meant to catch regressions. ~10-line fix: refuse or exclude an entry with no expectations
rather than scoring it.

### CI cannot authenticate, so no image has ever been built
**This is the single blocker on everything deployed.** `githubActionsDeployRole`'s OIDC trust
policy lists only `repo:HadithDev/hadith_translation_backend:*` and
`repo:HadithDev/hadith_translation_frontend:*`. `repo:HadithDev/ilmi-ai:*` is absent, so
`aws-actions/configure-aws-credentials` fails on the first step of `.github/workflows/deploy.yml`
and the build job never reaches `docker build`.

Verified 2026-11-17: 20 commits are on `origin/main`, and `ilmi-server` in ECR holds **0 images**.
The fix is one `StringLike` entry, applied with IAM write access:

```
AWS_PROFILE=admin ./infra/aws/fix-oidc-trust.sh
```

`infra/aws/oidc-trust-policy.json` is the whole document, version-controlled because the role is
**shared with both Hadith Translation repositories** — replacing it from memory would silently stop
trusting them, and that breaks their next deploy rather than this one. The script refuses to shrink
the trusted list for exactly that reason.

The failure reads as a GitHub problem rather than an AWS one — the step's error says the role
cannot be assumed, not that the repository is untrusted — so check the trust policy before
debugging the workflow.

### Only the datastores are deployed — the application has no image
Updated 2026-11-17 01:35. The infrastructure is now complete; **the only thing missing is the
image**, and that is blocked on the OIDC trust policy above, not on anything in this repository.

Running:

| | |
|---|---|
| `ilmi-neo4j` | **1/1**, Neo4j 5.26.33, `Started.` — the database initialised fresh at 2026-11-16T21:21:15Z and `NEO4J_AUTH` was accepted (`Changed password for user 'neo4j'`) |
| `ilmi-redis` | **1/1**, Redis 7.4.12, healthy |
| `neo4j.ilmi.internal` · `redis.ilmi.internal` | both A records registered → 172.31.7.232 |
| `ilmi-server` · `ilmi-ingest` · `ilmi-migrate` · `ilmi-enrich` | registered at revision 1, requesting the right secrets |
| `ilmi-server-tg` + listener rule 400 | `ilmi.hadithtranslation.com`, HTTP:3000, health check `/health` |
| `ilmi-server` · `ilmi-ingest` services | created, wired, **`desiredCount: 0`** |

⚠️ **`desiredCount` is 0 deliberately, and CI will not raise it.** Revision 1 of each family
carries the image tag `:main`, which does not exist, so a task at desired ≥ 1 would sit in a
pull-image backoff generating failure events. `update-service --force-new-deployment` — what the
workflow runs — does **not** change `desiredCount`. So after the first successful build someone
must scale `ilmi-server` and `ilmi-ingest` to 1 by hand, once. It is the last manual step.

`ilmi.hadithtranslation.com/health` returns **503** until then, which is correct: the rule and
target group exist, the target group has no targets.

CloudWatch confirms the queue has never carried a message. Phase A7, steps in
`infra/aws/HANDOFF.md`.

### The six secrets are unverified
`ilmi/backend/secrets` was last written 2026-11-15T23:33 and holds two versions. Whether all six
keys are present is unknown from a read-only identity — `claude-migration-deny` explicitly denies
`secretsmanager:GetSecretValue`, deliberately. Run `infra/aws/check-secrets.sh` with an admin
profile; it prints names and lengths only, never values, and also catches `NEO4J_AUTH` set to a
bare password and `NEO4J_AUTH`/`NEO4J_PASSWORD` disagreeing with each other.

### `PUBLICATION_ILMI_QUEUE_URL` is unset
Set in no task definition, so `destinations.js` resolves the ilmi destination `enabled: false` and
`outbox.enqueue` **writes nothing while reporting success**. Upstream's
`scripts/ops/ilmi-sync-wire-up.sh set-env` does it — but only once `publication/` is in the deployed
image, or it switches on a code path that is not there.

### Upstream `publication/` is uncommitted
1,732 lines untracked in the Hadith Translation working tree, with the Ilmi sync service on top. One
`git clean` loses the bridge. **Not ours to commit** — another agent owns that tree.

### Retrieval has no traversal or reranker
Vector fusion is the whole ranking. A narration reachable only by an edge — a kitab sibling, a
verse reference, a scholar-signed juristic relation — is missed, and `RetrievalResult.steps` is
always empty. `KIND_WEIGHTS` is an informed guess that the gold set should settle. A cross-encoder
reranker over the top 20 is probably the largest precision win still available.

### Verses and tafsir are retrievable in the contract but not in practice
`Citation` carries them; the retriever searches only `:Hadith` vectors. A question whose answer is
a verse finds nothing — which is the qawwam case.

### The agent answers in one round
`MAX_RETRIEVAL_ROUNDS` is 3 and unused. No reflection-driven re-search, no query transformation
(step-back and HyDE are configured as a job and never called), no conversation history — a
follow-up saying "it" has no referent.

## Medium

### A declared secret must exist even when the code treats it as optional
`apps/server/src/config/env.ts:56` has `TELEGRAM_BOT_TOKEN: z.string().optional()`, so the
application runs happily without it. But while `infra/ecs/ilmi-server.json` *declared* it in
`secrets`, ECS resolved it before starting the container, and a key absent from
`ilmi/backend/secrets` failed the task with `ResourceInitializationError` — the application never
ran at all, so its tolerance was irrelevant. Removed from the task definition 2026-11-15.
**The general rule, which will bite again:** optional in Zod and optional in a task definition are
different things. Adding an optional config key means adding it to the schema *or* the task
definition, never both unless the key will always exist.

### No way to reach the container instance
There is no SSH key for `hadith-ecs-node` usable from here and SSM Session Manager was never set
up — the instance profile carries no `AmazonSSMManagedInstanceCore`, so `aws ssm start-session`
cannot attach. Anything requiring a shell on the host is therefore blocked: host sysctls (see
[[#Redis runs with host memory overcommit disabled]]), inspecting the host-path volumes under
`/var/lib/ilmi/`, and `redis-cli`/`cypher-shell` against a running datastore.
Workarounds in use: CloudWatch logs for anything a container prints, and container `healthCheck`
commands for anything that needs to run *inside* a container (this is how Redis was verified to
accept connections at all). ECS Exec would be the proper fix and needs `ssmmessages:*` on the
**task** role — `ilmi-redis` and `ilmi-neo4j` currently have no task role.

### Redis runs with host memory overcommit disabled
`ilmi-redis` logs `WARNING Memory overcommit must be enabled!` on every start. `vm.overcommit_memory`
is not set on the ECS node, so a `fork()` for an AOF rewrite can fail under memory pressure even
when memory is nominally available. Mitigated rather than fixed: `maxmemory` is 384mb inside a
1024 MiB container, so a worst-case copy-on-write fork still fits, and the node has ~21 GiB free.
The real fix is `sysctl vm.overcommit_memory=1` on the host — which needs SSM or SSH, and
[[#No way to reach the container instance]] applies.

### Datastore ports are unreachable across nodes
`neo4j.ilmi.internal:7687` and `redis.ilmi.internal:6379` work today only because every task runs
on the same single EC2 instance. The node's security group (`sg-07bfa9b7dc305e18a`) admits **only**
TCP 32768-65535 from the ALB's security group — it has no self-referencing rule — so a server task
placed on a second node could not reach a datastore on the first. `infra/aws/sync-discovery.sh`
would still publish a correct address, so it resolves and then times out, which reads as the
datastore being down rather than as a firewall.
Both host-path volumes have the same single-node assumption: data does not follow a task to another
instance. Fix both before adding a node — see `infra/ecs/README.md`.

### No isnad chains
0 of 12,367 narrations have one. 2,875 narrators and 34,153 links are already scraped for Nasai and
never loaded; `Narratordetails` lacks the external-identity columns. The cheapest real
differentiator available. Phase B4.

### Tafsir is unreviewed
All 93,153 sections are `reviewState: imported`, bulk-loaded 2026-02-01. There is no review path for
tafsir upstream at all. Honest today because the state travels with every section; a problem the
moment anyone wants to claim one was checked.

### `ANTHROPIC_API_KEY` is still a hard boot requirement
`apps/ingest/src/config.ts` demands it and the worker never uses it. Harmless with a placeholder,
but it is a required variable that means nothing — remove it when the enrichment worker lands and
the real key requirement becomes `OPENROUTER_API_KEY`.

## Low

### `Hadiths.reference` is empty corpus-wide
Citations are synthesised as `collection + conventionalId`. Both parts are real; the string is not
stored anywhere upstream.

### One orphan row
A single Musnad Ahmad Urdu translation with no Arabic or English sibling.

## Fixed, kept for the pattern

These are the **silent-failure class** — everything reported healthy. Suspect this class first when
something returns empty rather than erroring.

| Was | Why it was invisible |
|---|---|
| The live queue path rejected 82% of the corpus | The bolt driver **drops** `undefined` map entries rather than sending null, so Neo4j rejected the statement for a missing parameter. The batched path had `?? null` and the live path did not — bulk loads looked perfect |
| Keyword search returned nothing for weeks | The full-text index was declared over `matnAr`/`matnEn` while ingestion writes `matn_ar`/`matn_en`. An index over absent properties reports **ONLINE at 100%** and returns no rows — indistinguishable from an empty corpus |
| `applySchema` could never repair that | `CREATE … IF NOT EXISTS` is what makes a boot-time schema idempotent, and what makes it incapable of correcting an existing wrong index. Now detects drift and drops first |
| One replay discarded a whole chunk | Postgres **aborts** a transaction on a constraint violation; catching the exception in JavaScript does not un-abort it. Now `ON CONFLICT DO NOTHING` |
| A hard-coded `grade: "sahih"` in the UI | `MessageTurn` spread a literal onto every card regardless of what the citation said. The contract now makes that unexpressible — `gradeAssessed` is required and the card qualifies it |
| Three of four vector indexes were silently missing | All four were declared `FOR (e:Embedding) ON (e.vector)` with different names. Neo4j permits ONE index per label-and-property pair, so the first was created and the rest skipped without error — `IF NOT EXISTS` found an equivalent index. Three kinds had no index and would have returned nothing. Each kind now carries its own label |
| The enrichment worker looped forever on a persistent failure | It selects by "has no enrichment at this version", and a FAILED narration still has none — so the same rows were re-selected every page. An invalid model id made every call fail and the run never terminated. It now tracks what it has attempted in-run |
| `:batch` on a model id looked like free money | Halves the price and enrichment has no latency requirement — but OpenRouter refuses it outright: the batch tier is a separate asynchronous API, not an id suffix. Worth building for a corpus-wide pass; not for a run of fifty |
| Structured output was documented but never wired | The contract said the schema "is handed to the model as its structured-output schema". Nothing passed it, so the model free-formed JSON and got it partly right — which is worse than wrong, because a half-filled object validates for the fields it did supply. Now derived from the zod schema via `zod-to-json-schema` and sent as `response_format` with `strict: true` |
| Sufficiency contradicted the answer it labelled | `judge()` returned "sufficient" for three or more narrations. Eight were retrieved for a question about swallowing water during wudu, none addressing it — the prose said so at length while the label beside it said sufficient. Now a `reflection` model call that reads the narrations against the question, failing toward `partial` so a broken judgement cannot claim adequacy |
| The model was asked to echo an id it had no knowledge of | `hadithId` is `z.coerce.string()`, which the derived JSON Schema treats as OPTIONAL — so the model omitted it on about a fifth of calls and those enrichments were discarded. Removed from the schema sent to the model and injected by the worker, which knows it |
| A renamed field silently became version 0 | `payloadVersion` → `sentVersion`; the missing field defaulted to 0, so every freshly-synced row was then classified *stale*. Now throws — `0` is a legitimate version and absence cannot be folded into it with `\|\|` |

## Related
[[roadmap]] · [[decision-register]] · [[ingestion]]
