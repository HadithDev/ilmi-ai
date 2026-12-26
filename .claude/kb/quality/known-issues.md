---
title: Known issues
updated: 2026-12-26
---

# Known issues

Skim before proposing a change. Several are traps where the obvious fix breaks something else.

Severity: **critical** blocks correctness of answers · **high** blocks a phase · **medium** real but
worked around · **low** cosmetic or deferred.

## Critical

### A credential-stealing loader was planted in this repository
Removed from history on 2026-12-10, but it came back once already, credentials are still to be rotated, and GitHub's pull-request refs still hold it. See [[init-loader-implant]].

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

### QUL tafsir licences are unconfirmed

[[adr-024-tafsir-lives-in-ilmi]] imports QUL's tafsir into Ilmi, and since 2026-12-26 it does
([[tafsir]]). Every one of the 108 tafsirs measured on 2026-12-14 was marked "Licence not yet
confirmed", which QUL treats as all rights reserved; every edition is stored `licence_state:
unconfirmed`. Importing for internal derivation and quoting sections in public answers are different
questions. **Do:** confirm each edition's licence with its publisher before it is served. High
because it blocks serving, not importing.

### Tafsir sections cannot name their scholar
QUL ships an edition name but no author, so `tafsir_editions.author` is NULL for all 108. Rule 4
needs the mufassir named, and an edition title ("Mokhtasar", "Al-Muyassar") does not do it. **Do:**
fill `author` per edition by hand before any tafsir is served. High because it blocks serving.

### The gold set scores 1.000 over nothing
Four placeholder entries with empty expectation lists, and `recallAtK` **rewards** an empty `must`.
So Phase B's baseline is a perfect score by construction — the worst possible starting point for a
metric meant to catch regressions. ~10-line fix: refuse or exclude an entry with no expectations
rather than scoring it.

### Serving, with an empty corpus
Updated 2026-11-17 05:10. `SESSION_SECRET` was added (secret version `25b00cb9`) and the server
came up on its own — ECS re-resolves secrets on every placement attempt, so no deployment had to be
forced. `https://ilmi.hadithtranslation.com/health` returns `{"status":"ok"}`, both ALB targets are
healthy on dynamic ports 32785/32786.

| | |
|---|---|
| `ilmi-server` | **1/1**, revision 4 |
| `ilmi-ingest` | **1/1**, graph schema applied, polling `hadith-publication-ilmi` at concurrency 4 |
| `ilmi-neo4j` · `ilmi-redis` | 1/1 each |
| `ilmi-enrich` | task definition, no service, **deliberately** — a manual run, not a standing fleet |

**The graph is empty.** Neo4j initialised fresh 2026-11-16T21:21:15Z and the queue has carried zero
messages, so there is a schema and no corpus. The interface loads; a question retrieves nothing.
Three things stand between here and an answer, in order: `PUBLICATION_ILMI_QUEUE_URL` upstream
(below), a sync of some narrations, and one `ilmi-enrich` run to produce vectors.

### What the secret holds, established without reading it
`claude-migration-deny` denies `secretsmanager:GetSecretValue`, so the contents have never been
visible from here. ECS gave them up anyway: a task that cannot resolve a key fails with *did not
contain json key `<NAME>`*, **naming every missing key in one message**. `ilmi-server` named
`SESSION_SECRET` and `ANTHROPIC_API_KEY` and nothing else — positive evidence that `DATABASE_URL`,
`NEO4J_PASSWORD` and `OPENROUTER_API_KEY` are all present and resolvable.

Worth keeping as a technique: **a service event is a read channel into a secret you cannot read.**
`infra/aws/check-secrets.sh` is the direct route for anyone holding an admin profile — names and
lengths only, and it also catches `NEO4J_AUTH` set to a bare password and `NEO4J_AUTH` disagreeing
with `NEO4J_PASSWORD`.

### `PUBLICATION_ILMI_QUEUE_URL` is unset
Set in no task definition, so `destinations.js` resolves the ilmi destination `enabled: false` and
`outbox.enqueue` **writes nothing while reporting success**. Upstream's
`scripts/ops/ilmi-sync-wire-up.sh set-env` does it — but only once `publication/` is in the deployed
image, or it switches on a code path that is not there.

### Upstream `publication/` is uncommitted
1,732 lines untracked in the Hadith Translation working tree, with the Ilmi sync service on top. One
`git clean` loses the bridge. **Not ours to commit** — another agent owns that tree.

### The new search is unmeasured beyond well-known narrations
Since 2026-12-26 ([[adr-028-plan-search-read]]). `search-eval.ts` checks whether 39 questions find a
narration any student would expect (38 did, 34 before; `eval/reports/2026-12-26-search-comparison.md`); it says nothing about the rest of the evidence and nobody
qualified has reviewed it. Unmeasured: how often the reader wrongly **rejects** a good hadith (it is
then lost to the answer), its judgement in Urdu and Arabic, and the rank weights.
Parallel narrations are not grouped, so one hadith in three collections can take three of five
places. Fix: the gold set (B1), then a parallels table.

### Verses and tafsir are retrievable in the contract but not in practice
`Citation` carries them; the retriever searches only `:Hadith` vectors. A question whose answer is
a verse finds nothing — which is the qawwam case.

## Medium

### Open fallbacks and the new reranker are unmeasured
Since 2026-12-26 ([[adr-027-open-models-only]]). None of this has been run:

- **Fallbacks under strict JSON.** `deepseek/deepseek-v4.1-flash` as the router's fallback and
  `z-ai/glm-5.3-flash` as the judge's are only asked for structured output via
  `require_parameters`. A router reply that does not parse fails toward `evidence`; a plan that does
  not parse leaves only the question to search with; a reading that does not parse makes the answer partial.
- **DeepSeek V4 Pro on the quote-check rewrite** ([[adr-029-deepseek-backs-the-writer]]). Compared
  once as a writer, bluntest of the three. How well it repairs a quotation is unknown.
- **Nothing detects a model writing its own notes into an answer.** Kimi did, 3 times in 27, and was
  removed for it. It was found by reading; a check for it is not built.
- **GLM misquotes in Urdu and Arabic.** 6 of its 16 sourced drafts put altered words in quotation marks
  (`eval/reports/2026-12-26-urdu-arabic.md`). The quote check caught them, repaired five and told the
  reader about the sixth. Anything the check cannot see ([[guardrails]]) reaches the reader. **Medium.**
- **DeepSeek V4 Pro, if GLM is down:** it answered one Arabic question in English, and thinks for about
  a minute on a detailed answer.
- The stray-word check ([[adr-030-clean-urdu-and-arabic]]) sees scripts, not languages.
- **`qwen/qwen3-reranker-8b`** replaced `cohere/rerank-5-fast` with no quality measurement, in any
  language; Urdu was unvalidated before and still is. `RERANK_MODEL` reverts it.
- **Enrichment on `deepseek/deepseek-v4.1-flash`** has never been run against the enrichment schema.
  Enrichment is on hold.

Fix: a gold set (B1), and until then a comparison run that forces each fallback, and a small
enrichment batch before any large one.

### The question bank's cluster threshold is unmeasured
`HARVEST_THRESHOLD` is 0.85 for bge-m3 by judgement, not measurement ([[question-bank]]); 0.80 was
read and found too loose on the first harvest. Too low merges
different questions into one cluster and the ranking overstates them; too high splits paraphrases and
understates them. Nothing fails either way. Fix: read the borderline joins each run prints, hand-check
50 pairs, and set it from that.

### The router is unmeasured
Every message is classified by a router model before anything is searched ([[adr-017-route-before-retrieving]]):
`chat`, `general` or `evidence`. There is no labelled routing set — the gold set has no route
column — so the misroute rate is unknown. It fails toward `evidence` on an error or an unparseable
reply, which does not help with a confident wrong answer. The costly mistake is a religious
question routed to `general`: the answer would be unsourced and, unlike an evidence answer, would
pass through no citation validator, only prompt rules (`GENERAL_RULES`). Nothing logs the route
against the question for review either, beyond `AskResponse.route`. The comparison workflow ([[runbooks]]) adds labels for 30 questions, not a gold set. Fix: add route labels to the
gold set under B1 and report routing accuracy next to recall.

### Open-model answer quality was compared once, and not against a gold set
[[adr-019-glm-writer-and-models-in-repo]] switched all four jobs to open models (GLM 5.4 writes)
after three 30-question runs on 2026-12-12 (`eval/reports/2026-12-12-model-comparison.md`).
**Measured:** cost, latency, routing against 30 labels, answers with an unverified quote (0 or 1 per
run), errors (0), and style by crude string counts on 18 evidence answers, plus answers read by
hand. **Not measured:** anything against a gold set (it is empty, see above); Urdu and Arabic
quality beyond reading a few answers, with no recorded review by a reader of those languages;
provider-to-provider variance for one model id; whether prompt caching applies; how often the
quotation check ([[guardrails]]) rejects a legitimate quote in Urdu or Arabic text; whether the
differences between runs are noise (one run each).

### The writer's phrasing has never been measured
The 2026-12-12 comparison credited GLM 5.4 with keeping a careful shape (8 scholar referrals in 18, one
"Yes"/"No" opening). 19 of those 23 answers were written by Opus ([[adr-027-open-models-only]]), so the
numbers say nothing about GLM. The 2026-12-26 re-run (`eval/reports/2026-12-26-writer-comparison.md`)
measured GLM honestly on cost, speed and leaks, not on referrals. Valid from the first run: Kimi K3.1 Pro 5 referrals and 5 "Yes"/"No"
openings, DeepSeek V4 Pro 1 and 4. Project rule 4 (religious context, never a ruling) is a product
rule and nothing mechanical enforces it: the quote check and citation validator do not see phrasing.
Fix: re-run the comparison, then a check or an eval on referral and openings; not built.

### Run-to-run variance in whether evidence is found
In the three comparison runs the deciders (route, quick, reflection) were the same open models and
the corpus was the same, yet the Urdu fasting question found no evidence in the Claude baseline of
run 1 and in the Kimi run (run 3), and found evidence in the DeepSeek and GLM runs. One run per
arm, so the cause is not isolated (decider or retrieval variance is the inference; the writer does
not decide whether evidence is found). Consequence: a single comparison cannot tell a writer's
"found evidence" count from chance, and an Urdu question can get a refusal on one asking and an
answer on the next. Not investigated; the fix starts with repeating a run on the same arm.

### The Muslim Tube subject namespace is enforced by the adapter, not the database
`external_subject` is plain text. `mt:` is checked in `channels/muslimtube.ts` on the way in, and
nothing in Postgres would stop a second channel writing a bare id that collided with a Muslim Tube
user's. One channel exists today, so this is latent rather than live — see
[[adr-013-external-channel-subjects]].

### A provider that stops reporting usage silently removes the daily limit
`input_tokens`/`output_tokens` are nullable, and the allowance reads null as nothing spent — which
is the right call for rows written before the columns existed, and for a provider that genuinely
reports no usage ([[adr-014-token-allowance]]). The consequence is that if OpenRouter stopped
returning `usage`, or `stream_options.include_usage` were dropped from the request, every answer
would cost zero and every user would have an unlimited day. Nothing fails, nothing logs, and the
first signal is the bill. Measured 2026-12-12: usage was reported (only the OpenRouter adapter remains, [[adr-027-open-models-only]]). An alert on "a day
with answers and no recorded tokens" would catch it; not built.

### A rolling deploy serves half the asset requests from the old task
Vite emits content-hashed filenames and ECS keeps both tasks registered while a deployment rolls.
The browser fetches the **new** `index.html`, asks for the **new** hashed stylesheet, and the load
balancer routes that request to the **old** task, which does not have the file. Measured on the
deployed site: three consecutive requests for the same stylesheet returned HTML, CSS, HTML.

The fallback made it silent — a missing asset answered `200` with `index.html` under a `text/css`
content type, so the page rendered **unstyled with no error anywhere**. `/assets` is now excluded
from the SPA fallback, so it 404s honestly instead.

The race itself remains: for the length of a rollout, some asset requests will 404 and a reload
fixes them. Removing it properly means serving `/assets` from somewhere both task generations
share — S3 behind the ALB, or a CDN — which is worth doing before anyone but us is using the site.

### A deploy never applies `infra/ecs/*.json`
The `Register task definitions` step reads the **live** definition and swaps only the image:

```
aws ecs describe-task-definition --task-definition "$family" --query taskDefinition > /tmp/$family.json
jq --arg img "$IMAGE" '.containerDefinitions[0].image = $img | del(...)' ...
```

Deliberate — it preserves changes made in the console instead of reverting them — and the files in
`infra/ecs/` are described as templates for creating a family the first time. The consequence is
easy to miss: **an edit to a task definition JSON is inert.** Secrets, env vars, CPU, memory, log
configuration, command — committed, reviewed, deployed, and with no effect whatsoever.

Demonstrated 2026-11-17: `ANTHROPIC_API_KEY` was removed from both JSONs and pushed; CI built the
new image and registered revision 3 **still carrying the key**, because it inherited revision 2's
secret list. Revision 4 had to be registered by hand from the live definition minus that key.

So a change to a task definition needs a `register-task-definition` of its own, and then a service
update to point at the new revision — CI's `update-service --task-definition <family>` resolves the
family's latest revision, so a revision registered *after* the deploy step is not picked up either.
`infra/aws/provision.sh` does the registration; doing it by hand is three commands.

Worth considering: have the deploy step diff the checked-in JSON against live and fail on drift. The
current silence is the same shape as every other entry in this file.

**One exception since 2026-12-13:** `infra/ecs/models.json` *is* applied, for the four `MODEL_*`
variables of `ilmi-server` only ([[adr-019-glm-writer-and-models-in-repo]]). Everything else in
`infra/ecs/*.json` is still inert.

### A declared secret must exist even when the code treats it as optional
`apps/server/src/config/env.ts` has `TELEGRAM_BOT_TOKEN: z.string().optional()`, so the
application runs happily without it. But while `infra/ecs/ilmi-server.json` *declared* it in
`secrets`, ECS resolved it before starting the container, and a key absent from
`ilmi/backend/secrets` failed the task with `ResourceInitializationError` — the application never
ran at all, so its tolerance was irrelevant. Removed from the task definition 2026-11-15.
**The general rule, which bit again:** optional in Zod and optional in a task definition are
different things. Adding an optional config key means adding it to the schema *or* the task
definition, never both unless the key will always exist.

It bit again with `ANTHROPIC_API_KEY`, and worse, because there the schema was not even optional.
It was required unconditionally with a comment explaining that `container.ts` constructed an
Anthropic client eagerly — true when written, false once the provider port landed. Both task
definitions declared it, neither secret held it, and `ilmi-server` and `ilmi-ingest` were refused
placement over a key no code path would have read. `ingest` has no model call of any kind.
**A comment justifying a requirement is not a test of it**; `apps/server/src/config/env.test.ts`
asserted the server boots with no Anthropic key at all. The key and provider were removed on
2026-12-26 ([[adr-027-open-models-only]]).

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

### Qdrant's storage is a host path, and it has already been lost once
**Happened 2026-11-18 22:04.** ECS replaced the `ilmi-qdrant` task and placed it on the second
container instance. Three things followed, none of which raised an error:

1. The host-path volume stayed on the old node, so the store came up **empty** — 2,824 vectors
   gone, and enrichment had to be re-run.
2. The Cloud Map record still pointed at the old node's address, so nothing could reach it at all.
   Every client got `ECONNREFUSED` against a name that resolved perfectly.
3. The service reported **ACTIVE 1/1 and HEALTHY** throughout, because Qdrant itself was fine. It
   was the only thing that was.

**Status 2026-12-12: single node.** The second container instance (`i-060107e663cbf9fe3`) was
drained and **terminated 2026-12-12** and the ASG is capped at 1, so `hadith-cluster` is one
`c7g.4xlarge`, `i-0117cd502d3804700` (172.31.7.232, 100 GB disk). Qdrant's host-path data was
copied there first: all **600,818 points across the 4 collections matched**, file checksums
matched, and Cloud Map `qdrant.ilmi.internal` was repointed. Ilmi search was down about five
minutes during the copy. The service was moved by the operator, so the **live task definition is
authoritative**; `infra/ecs/ilmi-qdrant.json` was updated to match the operation (placement
constraint now `i-0117cd502d3804700`) but the live JSON was not read back.

**One node removes the placement hazard and not the loss hazard.** A host path still means the
vectors live on one instance's disk: lose that instance and they go with it. **There is no Qdrant
backup.** Nightly S3 snapshots are being set up in a separate effort and are **not built in this
repository**. The real fix is an EBS volume that follows the task, or those snapshots, and it is
worth doing before the corpus is larger than a cheap re-embed — about an hour and $85 at one book,
and far worse at six.

Premise note for [[adr-011-vector-store-split]]: its "a cluster already at one node" reasoning is
true again; the two-node interlude (2026-11-18 to 2026-12-12) is what this entry records.

The saving grace is that it IS re-embeddable: enrichment output lives on the narration in Postgres,
so a lost store costs embeddings, never model calls.

### The verification floor is the owner's decision, and it has moved once
`publication/destinations.js` in the Hadith Translation repository declares a floor per
destination. **Ilmi's is `processed`**, and that is settled: asked to ensure only verified
narrations reach Ilmi, the owner was asked what verified meant — the two readings differ by 5.7× —
and answered *"by verified i mean processed"*.

On 2026-11-18 it was changed to `human_signed` by another session, reasoning that Ilmi answers
religious questions and an unreviewed narration presented as evidence is its catastrophic failure.
That argument is sound and is kept in the comment; it reaches the wrong conclusion because the risk
is carried elsewhere by design — a citation reports its verification level **per language**, and
`gradeAssessed` is required precisely so an answer can admit what has not been checked.

**Measured cost while it was in force: Sahih Bukhari alone lost 9,766 of 21,002 translations**, and
staging appeared to stall at 7,900 with the sync correctly reporting nothing left to do. A floor
change looks exactly like a finished job.

If a sync stops early with no error, check the floor before debugging the runner.

### Fixed: datastore ports were unreachable across nodes
**Historical as of 2026-12-12 — the cluster is one node again** (see the Qdrant entry above), so
the failure cannot currently recur. The security-group rule below is still in place and is what
makes a second node safe to add.

During the two-node period (`i-060107e663cbf9fe3`, since terminated, beside `i-0117cd502d3804700`),
every task ECS placed on the second node failed with `ECONNREFUSED` reaching
`qdrant.ilmi.internal:6333`, while Qdrant's own health check reported HEALTHY throughout — because
the node security group `sg-07bfa9b7dc305e18a` admitted only TCP 32768-65535 from the ALB's group
and **had no self-referencing rule**.

Fixed 2026-11-18 by adding one: tcp 0-65535 from `sg-07bfa9b7dc305e18a` to itself
(`sgr-0f08e159f5f227b1e`).

**What made it expensive was the intermittency.** A TCP probe from a one-off task found the port
open and the earlier failure was wrongly put down to DNS propagation; the probe had simply landed
on the same node as Qdrant. Placement is invisible in the error, so the same configuration appears
to work and fail at random.

**The diagnostic**: when a service-discovery name resolves correctly and still refuses the
connection, compare `tasks[0].containerInstanceArn` for the failing task against the datastore's
own. If they differ, it is the firewall, not the name.

Still true if a node is ever added: host-path volumes assume one node, so `ilmi-qdrant` placed on
the new node would come up **empty** — healthy, reachable and answering nothing, this system's
signature failure. Keep the placement constraint. See `infra/ecs/README.md`.

### No isnad chains
0 of 12,367 narrations have one. 2,875 narrators and 34,153 links are already scraped for Nasai and
never loaded; `Narratordetails` lacks the external-identity columns. The cheapest real
differentiator available. Phase B4.

### Tafsir is unreviewed
All 462,363 QUL sections are `review_state: imported` (2026-12-26). There is no review path for
tafsir at all. Honest today because the state travels with every section; a problem the
moment anyone wants to claim one was checked.

### Tafsir replay depends on QUL's CDN
[[adr-026-tafsir-import-append-only]] imports from `static-cdn.tarteel.ai` links, checked by md5.
If QUL removes a file, that edition cannot be rebuilt from this repo. A copy of all 108 files sits
in the operator's project files, outside AWS. **Do:** put them in an Ilmi bucket and point the
manifest at it, as ADR-024 intended.

### One QUL "tafsir" is grammar trees, not commentary
`ayah-dependency-graphs` (`qul:563`) is i'rab parse trees as SVG, 65 MB of markup. It is imported
as published. **Do:** leave it out when tafsir is vectorised, or it crowds out real commentary.

## Low

### The work trail is English-only
Step titles in the live trail ([[adr-020-live-work-trail]]) are English whatever the answer language.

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
| The client was never built, and the API's 404 looked like a deploy failure | `apps/web` sets `BASE = \"/v1\"` — relative, on the stated assumption of a shared origin in production. Nothing implemented it: the Dockerfile bundled four Bun entrypoints and no Vite build, so `/` answered `{\"code\":\"not_found\"}` from a server that was working perfectly. A correct assumption written as a comment, with no code behind it and nothing failing. The SPA now builds into the image and is served from the same origin, which also removes the CORS-with-credentials problem that an allow-list of frontend origins would have needed |
| CI had never once authenticated | `githubActionsDeployRole`'s OIDC trust policy named the two Hadith Translation repositories and not `ilmi-ai`, so `configure-aws-credentials` failed on the first step of the build job — 20 commits on `main` and 0 images in ECR. The step reports a role it cannot assume, never an untrusted repository, so it reads as a GitHub or OIDC-provider fault. The document is now version-controlled at `infra/aws/oidc-trust-policy.json` and applied by a script that refuses to trust fewer repositories than the live policy, because the role is shared and dropping one breaks *its* next deploy, days later |
| A config requirement outlived its reason | `ANTHROPIC_API_KEY` was required unconditionally because `container.ts` once built an Anthropic client eagerly. It stopped doing that when the provider port landed; the requirement stayed, carrying a comment that explained the obsolete reason convincingly enough to survive review. Two services were then refused placement over a key nothing reads, with no application log, while every test passed |
| A renamed field silently became version 0 | `payloadVersion` → `sentVersion`; the missing field defaulted to 0, so every freshly-synced row was then classified *stale*. Now throws — `0` is a legitimate version and absence cannot be folded into it with `\|\|` |

## Related
[[roadmap]] · [[decision-register]] · [[ingestion]]
