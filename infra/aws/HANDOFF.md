# Ilmi AI — infrastructure handoff

**What this is:** Ilmi AI is a question-answering service over verified Islamic texts. Its code,
CI pipeline and ECS task definitions are written and committed. **Nothing of its infrastructure
exists in AWS.** This brief is everything needed to create it.

Assume no context about this project. Every fact below was verified against the live account on
**2026-11-15** with a read-only identity.

---

## The account as it stands

| | |
|---|---|
| Account · region | `307299358414` · `us-east-2` |
| ECS cluster | `hadith-cluster` — **EC2 launch type**, bridge networking, 1 container instance |
| Container instance | `i-0117cd502d3804700` · `c7g.4xlarge` · **ARM64 / Graviton** |
| VPC · subnet · AZ | `vpc-0629f3eabb8627b0f` · `subnet-081bab5d8bf53dfef` · `us-east-2a` |
| Free capacity on it | **3,072 CPU units · 21,640 MiB** — enough for everything below |
| Load balancer | `hadith-alb`, internet-facing, `sg-0d2bb13f60bc37446` |
| ALB listeners | `80/HTTP` (rules: default only) · `443/HTTPS` (rules: priority 10, default) |
| Database | `hadith-prod-pg` (Postgres, private, not publicly accessible) |
| Roles that exist | `ecsTaskExecutionRole` · `githubActionsDeployRole` · `hadithTaskRole` · `ecsInstanceRole` |
| Queue that exists | `arn:aws:sqs:us-east-2:307299358414:hadith-publication-ilmi` + its DLQ, redrive at `maxReceiveCount: 5` |
| Secret that exists | `ilmi/backend/secrets` — already holds `OPENROUTER_API_KEY` |

**All six existing ECS services belong to a different application (Hadith Translation) and must not
be touched.**

---

## ⚠️ Three things not to do

1. **Do not modify or restart any `hadith-*` ECS service, task definition, or target group.** They
   are a live application. The only shared resource that needs changing is the ALB, and only to
   **add** a listener rule.
2. **Do not alter the IAM policy `claude-infra-readonly`.** It carries a deliberate explicit deny
   on `secretsmanager:GetSecretValue`. That deny is correct and should stay.
3. **Images must be `linux/arm64`.** The cluster instance is Graviton. An amd64 image will be
   pulled and then fail to start with an exec-format error, which reads like a broken entrypoint.

---

## What needs creating

A script already does items 1–5 idempotently: **`ilmi-ai/infra/aws/provision.sh`**. Run
`./provision.sh status` first, then `all`. Items 6 and 7 need a decision, so the script prints
instructions rather than acting. Doing it by hand instead is fine — the reasoning is below so the
choices are not guesses.

### 1. ECR repository `ilmi-server`

The CI pipeline (`.github/workflows/deploy.yml`) pushes to
`307299358414.dkr.ecr.us-east-2.amazonaws.com/ilmi-server` and will fail on its first run without
it. Scan-on-push, mutable tags, lifecycle policy keeping the last 20 images.

**Why 20 and not 5:** rolling back past the retention window is a known trap in this account.

### 2. IAM role `ilmiTaskRole`

Trust `ecs-tasks.amazonaws.com`. One inline policy, deliberately narrow:

```
sqs:ReceiveMessage, sqs:DeleteMessage, sqs:GetQueueAttributes, sqs:ChangeMessageVisibility
  on arn:aws:sqs:us-east-2:307299358414:hadith-publication-ilmi
```

**Nothing else.** No `SendMessage` — Ilmi is a read-only consumer and its role should say so. No
Secrets Manager: ECS injects secrets through the **execution** role, not the task role. That
distinction costs an hour the first time a task fails to start.

### 3. Grant `ecsTaskExecutionRole` read on the secret

```
secretsmanager:GetSecretValue on arn:aws:secretsmanager:us-east-2:307299358414:secret:ilmi/backend/secrets*
```

Without it, tasks **fail to start** — and the error surfaces as a stopped task with a
`ResourceInitializationError`, not as an application error, which is confusing the first time.

The trailing `*` matters: Secrets Manager ARNs carry a random six-character suffix.

### 4. Cloud Map private DNS namespace `ilmi.internal`

In `vpc-0629f3eabb8627b0f`. Register services `neo4j` and `redis` in it.

The task definitions address `bolt://neo4j.ilmi.internal:7687` and `redis.ilmi.internal:6379`. With
bridge networking and no service discovery there is no other way for them to find each other.

### 5. Neo4j as an ECS service

Task definition `ilmi-neo4j`: image `neo4j:5.26-community`, **1024 CPU / 4096 MiB**, bridge
networking, host ports 7687 and 7474, registered at `neo4j.ilmi.internal`.

- **5.x is required** — the retrieval design depends on native vector indexes, and Community
  edition does support them (verified).
- **Storage: a host bind mount** at `/var/lib/ilmi/neo4j/{data,logs}`, not EFS. The graph is
  **derived and disposable** — every node is rebuildable by replaying the sources, and a full
  reload takes about fifteen minutes. Paying for EFS and its latency to protect regenerable data is
  the wrong trade at this stage. If the instance is replaced, reseed.
- **Deployment config `maximumPercent=100, minimumHealthyPercent=0`.** A host bind mount and fixed
  host ports mean two copies cannot coexist. It must stop before it starts.
- Heap 1–2 GB, page cache 1 GB. The container's default will reserve several gigabytes.

**It needs `NEO4J_AUTH` in `ilmi/backend/secrets`, in the form `neo4j/<password>` — the whole
string, not just a password.** `NEO4J_PASSWORD` alone will not start the container.

### 6. A database for Ilmi on `hadith-prod-pg`

Needs a tunnel, not AWS API calls. The Hadith Translation repo has
`scripts/ops/db-tunnel.sh`; note **port 5433 is already taken by a local container**, so use
`HADITH_TUNNEL_PORT=5439`.

```sql
CREATE ROLE ilmi LOGIN PASSWORD '<choose>';
CREATE DATABASE ilmi OWNER ilmi;
```

Then add to `ilmi/backend/secrets`:

```
DATABASE_URL = postgres://ilmi:<password>@hadith-prod-pg.crowc8kiaki9.us-east-2.rds.amazonaws.com:5432/ilmi
```

**A separate role and database, not a schema on the shared one.** The Hadith Translation
application logs its full Sequelize config — password included — to CloudWatch on every startup, so
a shared credential is an already-exposed credential.

### 7. ALB target group and listener rule

- Target group `ilmi-server-tg`: HTTP, port 3000, **target type `instance`**, health check path
  `/health`, healthy threshold 2, unhealthy 3.
- A rule on the **443/HTTPS** listener, host-header condition on the chosen hostname, forwarding to
  that target group. **Priority 400** — verified free; existing rules are 10 and default.
- The hostname then needs a DNS record pointing at
  `hadith-alb-1658079390.us-east-2.elb.amazonaws.com`, and the 443 listener needs a certificate
  covering it.

The server task maps container port 3000 to **host port 0** (dynamic), which is why the target type
is `instance` rather than `ip`.

---

## Secret contents, when finished

**Corrected 2026-11-15. This list was wrong — it said five keys and omitted `SESSION_SECRET`,
which `apps/server/src/config/env.ts` requires with `min(32)`. Without it `ilmi-server` exits at
boot on a Zod `ConfigError`.**

`ilmi/backend/secrets` must hold these before `ilmi-server` will start:

| key | read by | status |
|---|---|---|
| `NEO4J_AUTH` | `ilmi-neo4j` | form `neo4j/<password>` — the whole string |
| `NEO4J_PASSWORD` | server, ingest | the password alone |
| `DATABASE_URL` | server, migrate | from step 6 |
| `SESSION_SECRET` | server | **min 32 chars.** Not signing anything yet; required so no environment reaches production without one |
| `OPENROUTER_API_KEY` | server, enrich | **required.** Serves both chat and embeddings; the embedder has no other adapter, so `loadEnv` demands it whatever `LLM_PROVIDER` is set to |

`ANTHROPIC_API_KEY` is **not** in this list. It was, and it should not have been: nothing reads it
unless `LLM_PROVIDER=anthropic`, which nothing sets, and `ingest` has no model call of any kind.
Requiring it cost `ilmi-server` and `ilmi-ingest` their first boot — ECS reported *did not contain
json key ANTHROPIC_API_KEY* and placed no task. It is optional in config and absent from both task
definitions. Adding it back to the secret is harmless; requiring it is not.

`TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` were added to the secret on 2026-12-12 (by the
operator; not verified from here) and are declared in `infra/ecs/ilmi-server.json` again, for the
Telegram channel. Declare them only where the secret holds them — the trap below.

### The trap that is worth stating plainly

**A key declared in a task definition's `secrets` must exist, whether or not the code needs it.**
ECS resolves every declared secret before the container starts. `env.ts` has
`TELEGRAM_BOT_TOKEN: z.string().optional()`, so the *application* is happy without it — but while
the task definition declared it, a missing key failed the task with a
`ResourceInitializationError` and it never reached the application at all. "Optional in code" and
"optional in the task definition" are different things.

### Updating the secret

⚠️ **`put-secret-value` replaces the entire secret.** `OPENROUTER_API_KEY` was already there and a
blind put would silently drop it. Read, merge, write — see `merge-ilmi-secrets.sh` in the workspace
root, which does exactly that and prompts before writing. Secrets Manager retains the previous
version, so a mistake is recoverable.

---

## How to verify it worked

```bash
AWS_PROFILE=<admin> ./infra/aws/provision.sh status
```

Then, in order:

1. `aws ecs describe-services --cluster hadith-cluster --services ilmi-neo4j` → `runningCount: 1`
2. From the container instance: `nc -z neo4j.ilmi.internal 7687` succeeds
3. Push to `main` in the Ilmi repository → CI builds, pushes, registers the three task definitions,
   runs `ilmi-migrate` as a one-off task, then updates services. It **skips services that do not
   exist yet**, so the first run is safe and the services are created by hand or on a second pass.
4. `curl https://<hostname>/health` → 200

**Expect `POST /v1/ask` to return 501.** That is by design, not a deployment fault — the answering
agent is still being built. `/health` and the web app are the correct things to check.

---

## What is not wanted

- No multi-AZ, no read replicas, no autoscaling. There is no traffic yet.
- No Neo4j Enterprise. Community is sufficient and keeps the on-premises option open.
- No EFS for the graph, for the reason in step 5.
- No new EC2 capacity. The existing instance has room.

## Who to tell what

Report back: the created target group ARN, the chosen hostname, and the output of
`provision.sh status`. The ARN is needed in `infra/ecs/ilmi-server.json`'s service definition, which
is a code change on the Ilmi side.
