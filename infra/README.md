# Infrastructure

Ilmi deploys onto the **existing `hadith-cluster`** in `us-east-2`, alongside the Hadith
Translation services. Everything below was verified against the live account on 2026-08-22;
re-check before relying on it, because none of it is managed by IaC.

## What this repository contains

| Path | What |
|---|---|
| `docker/Dockerfile` | One image, three roles selected by `command` override |
| `ecs/ilmi-server.json` | HTTP service — ALB-fronted, bridge networking |
| `ecs/ilmi-ingest.json` | Queue worker — no port |
| `ecs/ilmi-migrate.json` | Run-once task, executed before services roll |
| `../.github/workflows/deploy.yml` | Build, migrate, deploy |

The task definition JSON is a **template used to create each family the first time**. After that
the pipeline reads the *live* definition and patches only the image, so console changes are not
silently reverted.

> The upstream repository's task definitions live outside version control at the workspace root,
> which is why its runbook step "edit `ecs/taskdefs/<service>.json` then deploy" does not do what it
> appears to. Ilmi keeps them in the repository instead.

## Before the first deploy

These are manual. There is no IaC for the cluster, ALB, listener rules, target groups or security
groups — all of it was created by hand, and adding Ilmi grows that undocumented surface.

### 1. Extend the OIDC trust policy — blocks everything else

`githubActionsDeployRole` trusts only the two existing repositories. Until `repo:HadithDev/ilmi-ai:*`
is added to its trust policy, every deploy fails at the credentials step.

### 2. Create the ECR repository

```
aws ecr create-repository --repository-name ilmi-server --region us-east-2
```

Apply the same lifecycle policy the other repositories use — keep the last 5 images. Without it,
storage grows without bound.

### 3. Create the secret

Follow the established convention: **one secret per component holding many JSON keys**, not one
secret per credential. Secrets Manager bills per secret, which is why the upstream system pays
$0.40/month instead of $5.20.

```
aws secretsmanager create-secret --name ilmi/backend/secrets --region us-east-2 \
  --secret-string '{"DATABASE_URL":"…","OPENROUTER_API_KEY":"…","SESSION_SECRET":"…","TELEGRAM_BOT_TOKEN":"…"}'
```

**Do not share `hadith/backend/secrets`.** The upstream application logs its full database config —
including the password — to CloudWatch on every startup, so that credential is already exposed.
Ilmi gets its own secret and its own database user.

### 4. Grant the execution role access to it

Add the new secret's ARN to `ecsTaskExecutionRole`. Without this, tasks fail to start with a
message about pulling secrets that reads like an image-pull problem.

### 5. Create `ilmiTaskRole`

A new task role, not `hadithTaskRole` — that one grants S3 access to a bucket Ilmi has no business
touching. Ilmi's role starts empty; it needs nothing yet.

### 6. Database

A new database and user on the existing `hadith-prod-pg` instance. No new RDS instance: the
workload is conversations and feedback, and the corpus lives in Neo4j.

Keep the connection pool small. The instance is a `db.t4g.medium` shared with six upstream services
that each open up to 20 connections, so the connection budget is the scarce resource.

### 7. Neo4j and Redis

Neo4j does **not** belong on this cluster. It is stateful, and with vector indexes it wants more
memory than the free reservation on the single container instance. Run it in Docker on a dedicated
Graviton instance in the same VPC — the same pattern already used for the upstream Redis box — with
an EBS volume and nightly snapshots.

Give Ilmi its **own Redis** rather than sharing `172.31.33.136`. That box has spare capacity, but it
is `noeviction`, has no failover, and is already recorded as a single point of failure; sharing it
means an Ilmi queue problem can stall the hadith workers.

**Create a Route 53 private hosted zone at the same time.** The upstream Redis IP is hardcoded in
all six of its task definitions, so replacing that box means editing every one. The task definitions
here address `neo4j.ilmi.internal` and `redis.ilmi.internal` so that mistake is not repeated.

Put the Ilmi node and the Neo4j box **in the same availability zone**. The existing cluster node is
in `us-east-2b` and its Redis is in `us-east-2c`, so every queue operation crosses an AZ boundary —
a small cost and a millisecond of latency on every call, inherited for no reason.

### 8. Capacity

This section described a cluster that no longer exists. **Superseded 2026-11-15.**

The plan was a second capacity provider (`ilmi-ec2-cp`) on its own small `t4g.medium` ASG, with
Ilmi's services pinned to it, to keep a half-built worker away from the production API.

That is not what was built. The cluster was scaled down to a **single `c7g.4xlarge`**
(`hadith-ecs-node`) on the one capacity provider `hadith-ec2-cp`, and `ilmi-ec2-cp` was never
created. Ilmi shares the pool. Measured headroom on that node, 2026-11-15:

| | registered | remaining |
|---|---|---|
| CPU units | 16,384 | 3,200 |
| Memory (MiB) | 31,496 | 21,768 |

So capacity is not the constraint it was — `migrate` places fine. **CPU is the tight one**, because
`hadith-media-gen` reserves 12,288 units on its own; memory is comfortable. Ilmi's three tasks
reserve a few hundred units between them.

What this gave up: the isolation. A half-built Ilmi worker now shares a node with the production
Hadith API, and ECS places tasks by available resources, not by application. A runaway Ilmi task
competes for CPU with hadith. The protections are reservation limits in the task definitions and
nothing else — there is no cgroup-level guarantee beyond what `cpu`/`memory` buy.

⚠️ **Do not reintroduce `ilmi-ec2-cp` in `.github/workflows/deploy.yml` without creating it first.**
`run-task` against a non-existent capacity provider fails with an `InvalidParameterException` that
names the strategy and not the provider, so it reads like a malformed request rather than a missing
resource.

Adding a node to the same cluster does **not** segregate the applications. ECS places tasks by
available capacity, so without a separate capacity provider or placement constraints the two
applications interleave across nodes.

### 9. ALB, DNS and TLS

- Target group for `ilmi-server`, health check path `/health`
- A host-based listener rule. Priority 10 is the only one in use, so the space is open
- **Reissue the us-east-2 ACM certificate** to cover the new hostname — it currently carries three
  names, and a fourth needs a new certificate
- If CloudFront serves the static frontends, its certificate must be in **us-east-1** regardless of
  where everything else lives. This one is easy to miss

### 10. Log retention

Task definitions set `awslogs-create-group`, so groups appear automatically — at *never expire*
unless set. The existing groups all use 7 days.

## Frontends

`apps/web` and `apps/website` are static builds and do not belong on ECS. CI runs the build, syncs
to S3 and invalidates CloudFront. That costs cents rather than a task, keeps the constrained cluster
budget for the server and worker, and means the public site does not share a failure domain with the
API.

## Verify the runtime before committing to it

```
bun run smoke:infra
```

Bun's remaining compatibility gaps are in libraries doing socket-level work, and this stack has
exactly two that matter: the Neo4j driver and BullMQ via ioredis. Run this on the first arm64 image,
not after the architecture depends on them. If either fails, the same Hono code runs unchanged on
Node — which is part of why Hono was chosen over a Node-coupled framework.
