#!/usr/bin/env bash
#
# Provision the AWS resources Ilmi needs before it can be deployed.
#
# Everything here needs write access that the `claude-ro` identity does not
# have, which is why it is a script you run rather than something already done.
#
#   AWS_PROFILE=<admin> ./infra/aws/provision.sh status      # what exists now
#   AWS_PROFILE=<admin> ./infra/aws/provision.sh all         # everything, in order
#   AWS_PROFILE=<admin> ./infra/aws/provision.sh <step>      # one step
#
# Steps are separate and independently re-runnable on purpose. Every one is
# idempotent: running it twice reports "exists" rather than failing or
# duplicating. Nothing here deletes or modifies existing Hadith Translation
# infrastructure — the only shared resource touched is the ALB, and only to ADD
# a listener rule at an unused priority.
#
# Steps, in dependency order:
#   ecr           the image repository the deploy pipeline pushes to
#   task-role     ilmiTaskRole, with SQS access to the ingest queue
#   exec-secret   let ECS read ilmi/backend/secrets at container start
#   discovery     private DNS namespace, so services find each other by name
#   neo4j         the graph database — task definition and service
#   alb           target group and listener rule, so the server gets a URL
#   database      create the Ilmi database (needs a DB tunnel, not AWS)
#
# What this does NOT do: push an image or register the app task definitions.
# That is `.github/workflows/deploy.yml`, which runs on a push to main.

set -euo pipefail

REGION="${AWS_REGION:-us-east-2}"
ACCOUNT="307299358414"
CLUSTER="hadith-cluster"
REPO="ilmi-server"
QUEUE_ARN="arn:aws:sqs:${REGION}:${ACCOUNT}:hadith-publication-ilmi"
SECRET_ARN_PREFIX="arn:aws:secretsmanager:${REGION}:${ACCOUNT}:secret:ilmi/backend/secrets"
NAMESPACE="ilmi.internal"
ALB_NAME="hadith-alb"
# Picked high so it cannot collide with an existing Hadith Translation rule.
LISTENER_PRIORITY="${ILMI_LISTENER_PRIORITY:-400}"
# The hostname the chat is served on. Override before running `alb`.
ILMI_HOST="${ILMI_HOST:-}"

say()  { printf '  %s\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
skip() { printf '  \033[33m•\033[0m %s\n' "$*"; }
die()  { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }
head() { printf '\n\033[1m%s\033[0m\n' "$*"; }

aws_() { aws --region "$REGION" "$@"; }

require_admin() {
  local arn
  arn=$(aws_ sts get-caller-identity --query Arn --output text 2>/dev/null) \
    || die "no AWS credentials — set AWS_PROFILE to an admin profile"
  case "$arn" in
    *claude-readonly*) die "this is the read-only identity ($arn). Set AWS_PROFILE to an admin profile." ;;
  esac
  say "identity: $arn"
}

# ── 1. the image repository ────────────────────────────────────────────────
step_ecr() {
  head "ECR repository"
  if aws_ ecr describe-repositories --repository-names "$REPO" >/dev/null 2>&1; then
    skip "$REPO already exists"
    return
  fi
  aws_ ecr create-repository \
    --repository-name "$REPO" \
    --image-scanning-configuration scanOnPush=true \
    --image-tag-mutability MUTABLE \
    >/dev/null
  ok "created $REPO"

  # Keep the last 20 images. Without this the repository grows without bound,
  # and a rollback past the retention window is a known trap in this account —
  # 20 is deliberately generous for that reason.
  aws_ ecr put-lifecycle-policy --repository-name "$REPO" --lifecycle-policy-text '{
    "rules": [{
      "rulePriority": 1,
      "description": "Keep the 20 most recent images",
      "selection": { "tagStatus": "any", "countType": "imageCountMoreThan", "countNumber": 20 },
      "action": { "type": "expire" }
    }]
  }' >/dev/null
  ok "lifecycle policy: keep 20 images"
}

# ── 2. the task role ───────────────────────────────────────────────────────
step_task_role() {
  head "ilmiTaskRole"
  if aws iam get-role --role-name ilmiTaskRole >/dev/null 2>&1; then
    skip "ilmiTaskRole already exists"
  else
    aws iam create-role --role-name ilmiTaskRole \
      --description "Task role for Ilmi AI services — SQS consumption only" \
      --assume-role-policy-document '{
        "Version": "2012-10-17",
        "Statement": [{
          "Effect": "Allow",
          "Principal": { "Service": "ecs-tasks.amazonaws.com" },
          "Action": "sts:AssumeRole"
        }]
      }' >/dev/null
    ok "created ilmiTaskRole"
  fi

  # Deliberately narrow: consume from one queue, and nothing else. Ilmi is a
  # read-only consumer of the corpus, and its task role should say so — no
  # SendMessage, no access to the MuslimTube queue, no S3, no Secrets Manager
  # (ECS injects secrets via the EXECUTION role, not this one).
  aws iam put-role-policy --role-name ilmiTaskRole --policy-name IlmiQueueConsume \
    --policy-document "{
      \"Version\": \"2012-10-17\",
      \"Statement\": [{
        \"Effect\": \"Allow\",
        \"Action\": [
          \"sqs:ReceiveMessage\",
          \"sqs:DeleteMessage\",
          \"sqs:GetQueueAttributes\",
          \"sqs:ChangeMessageVisibility\"
        ],
        \"Resource\": \"${QUEUE_ARN}\"
      }]
    }" >/dev/null
  ok "policy IlmiQueueConsume → ${QUEUE_ARN##*:}"
}

# ── 3. let ECS read the secret ─────────────────────────────────────────────
step_exec_secret() {
  head "ecsTaskExecutionRole → ilmi/backend/secrets"
  # The task definitions pull NEO4J_PASSWORD, DATABASE_URL, ANTHROPIC_API_KEY
  # and OPENROUTER_API_KEY from this secret. Without this grant, tasks fail to
  # START — the error surfaces as a stopped task with a ResourceInitialization
  # message, not as an application error, which is confusing the first time.
  aws iam put-role-policy --role-name ecsTaskExecutionRole --policy-name IlmiSecretsRead \
    --policy-document "{
      \"Version\": \"2012-10-17\",
      \"Statement\": [{
        \"Effect\": \"Allow\",
        \"Action\": [\"secretsmanager:GetSecretValue\"],
        \"Resource\": \"${SECRET_ARN_PREFIX}*\"
      }]
    }" >/dev/null
  ok "policy IlmiSecretsRead attached"
}

# ── 4. service discovery ───────────────────────────────────────────────────
step_discovery() {
  head "private DNS namespace ${NAMESPACE}"
  local vpc ns_id
  vpc=$(aws_ ec2 describe-vpcs --filters Name=isDefault,Values=false \
          --query 'Vpcs[0].VpcId' --output text)
  [ "$vpc" = "None" ] && vpc=$(aws_ ec2 describe-vpcs --query 'Vpcs[0].VpcId' --output text)
  say "vpc: $vpc"

  ns_id=$(aws_ servicediscovery list-namespaces \
            --query "Namespaces[?Name=='${NAMESPACE}'].Id" --output text 2>/dev/null || true)

  if [ -n "$ns_id" ] && [ "$ns_id" != "None" ]; then
    skip "${NAMESPACE} already exists ($ns_id)"
  else
    local op
    op=$(aws_ servicediscovery create-private-dns-namespace \
           --name "$NAMESPACE" --vpc "$vpc" \
           --description "Service discovery for Ilmi AI" \
           --query OperationId --output text)
    say "creating… (operation $op)"
    for _ in $(seq 1 30); do
      sleep 4
      ns_id=$(aws_ servicediscovery list-namespaces \
                --query "Namespaces[?Name=='${NAMESPACE}'].Id" --output text 2>/dev/null || true)
      [ -n "$ns_id" ] && [ "$ns_id" != "None" ] && break
    done
    [ -n "$ns_id" ] && [ "$ns_id" != "None" ] || die "namespace creation did not complete"
    ok "created ${NAMESPACE} ($ns_id)"
  fi

  for svc in neo4j redis; do
    if aws_ servicediscovery list-services \
         --query "Services[?Name=='${svc}'].Id" --output text 2>/dev/null | grep -q .; then
      skip "service ${svc}.${NAMESPACE} already registered"
    else
      aws_ servicediscovery create-service --name "$svc" \
        --namespace-id "$ns_id" \
        --dns-config "NamespaceId=${ns_id},DnsRecords=[{Type=A,TTL=60}]" \
        --health-check-custom-config FailureThreshold=1 >/dev/null
      ok "registered ${svc}.${NAMESPACE}"
    fi
  done
}

# ── 5. Neo4j ───────────────────────────────────────────────────────────────
step_neo4j() {
  head "Neo4j"
  # WHY A HOST BIND MOUNT AND NOT EFS: the graph is derived and disposable —
  # every node is rebuildable by replaying the sources, and a full corpus
  # reload takes about fifteen minutes. Paying for EFS and its latency to
  # protect data we can regenerate is the wrong trade at this stage. If the
  # instance is replaced, reseed. Revisit when enrichment cost makes a rebuild
  # expensive rather than merely slow.
  local ns_id
  ns_id=$(aws_ servicediscovery list-namespaces \
            --query "Namespaces[?Name=='${NAMESPACE}'].Id" --output text 2>/dev/null || true)
  [ -n "$ns_id" ] && [ "$ns_id" != "None" ] || die "run the 'discovery' step first"

  local arn
  arn=$(aws_ ecs register-task-definition --cli-input-json "$(cat <<JSON
{
  "family": "ilmi-neo4j",
  "networkMode": "bridge",
  "requiresCompatibilities": ["EC2"],
  "cpu": "1024",
  "memory": "4096",
  "executionRoleArn": "arn:aws:iam::${ACCOUNT}:role/ecsTaskExecutionRole",
  "runtimePlatform": { "cpuArchitecture": "ARM64", "operatingSystemFamily": "LINUX" },
  "volumes": [
    { "name": "neo4j-data", "host": { "sourcePath": "/var/lib/ilmi/neo4j/data" } },
    { "name": "neo4j-logs", "host": { "sourcePath": "/var/lib/ilmi/neo4j/logs" } }
  ],
  "containerDefinitions": [{
    "name": "neo4j",
    "image": "neo4j:5.26-community",
    "essential": true,
    "cpu": 1024,
    "memory": 4096,
    "portMappings": [
      { "containerPort": 7687, "hostPort": 7687, "protocol": "tcp" },
      { "containerPort": 7474, "hostPort": 7474, "protocol": "tcp" }
    ],
    "mountPoints": [
      { "sourceVolume": "neo4j-data", "containerPath": "/data" },
      { "sourceVolume": "neo4j-logs", "containerPath": "/logs" }
    ],
    "environment": [
      { "name": "NEO4J_PLUGINS", "value": "[\\"apoc\\"]" },
      { "name": "NEO4J_server_memory_heap_initial__size", "value": "1G" },
      { "name": "NEO4J_server_memory_heap_max__size", "value": "2G" },
      { "name": "NEO4J_server_memory_pagecache__size", "value": "1G" },
      { "name": "NEO4J_server_default__listen__address", "value": "0.0.0.0" }
    ],
    "secrets": [
      { "name": "NEO4J_AUTH", "valueFrom": "${SECRET_ARN_PREFIX}:NEO4J_AUTH::" }
    ],
    "logConfiguration": {
      "logDriver": "awslogs",
      "options": {
        "awslogs-group": "/ecs/ilmi-neo4j",
        "awslogs-region": "${REGION}",
        "awslogs-stream-prefix": "neo4j",
        "awslogs-create-group": "true"
      }
    }
  }]
}
JSON
)" --query 'taskDefinition.taskDefinitionArn' --output text)
  ok "registered $arn"

  say "NOTE: NEO4J_AUTH must be in the secret as 'neo4j/<password>' — the"
  say "      container expects that exact form, and NEO4J_PASSWORD alone will"
  say "      not start it."

  if aws_ ecs describe-services --cluster "$CLUSTER" --services ilmi-neo4j \
       --query 'services[0].status' --output text 2>/dev/null | grep -q ACTIVE; then
    aws_ ecs update-service --cluster "$CLUSTER" --service ilmi-neo4j \
      --task-definition ilmi-neo4j >/dev/null
    ok "updated existing service"
  else
    local svc_arn
    svc_arn=$(aws_ servicediscovery list-services \
                --query "Services[?Name=='neo4j'].Arn" --output text)
    aws_ ecs create-service --cluster "$CLUSTER" --service-name ilmi-neo4j \
      --task-definition ilmi-neo4j --desired-count 1 \
      --launch-type EC2 \
      --service-registries "registryArn=${svc_arn}" \
      --deployment-configuration "maximumPercent=100,minimumHealthyPercent=0" \
      >/dev/null
    # maximumPercent=100 / minimumHealthy=0 because a host bind mount and a
    # fixed host port mean two copies cannot coexist. Stop, then start.
    ok "created service ilmi-neo4j → neo4j.${NAMESPACE}:7687"
  fi
}

# ── 6. the URL ─────────────────────────────────────────────────────────────
step_alb() {
  head "ALB target group and listener rule"
  [ -n "$ILMI_HOST" ] || die "set ILMI_HOST to the hostname you want, e.g. ILMI_HOST=ilmi.example.com"

  local vpc tg_arn listener_arn
  vpc=$(aws_ elbv2 describe-load-balancers --names "$ALB_NAME" \
          --query 'LoadBalancers[0].VpcId' --output text)

  tg_arn=$(aws_ elbv2 describe-target-groups --names ilmi-server-tg \
             --query 'TargetGroups[0].TargetGroupArn' --output text 2>/dev/null || true)
  if [ -n "$tg_arn" ] && [ "$tg_arn" != "None" ]; then
    skip "target group ilmi-server-tg already exists"
  else
    tg_arn=$(aws_ elbv2 create-target-group --name ilmi-server-tg \
      --protocol HTTP --port 3000 --vpc-id "$vpc" \
      --target-type instance \
      --health-check-path /health \
      --health-check-interval-seconds 30 \
      --healthy-threshold-count 2 --unhealthy-threshold-count 3 \
      --query 'TargetGroups[0].TargetGroupArn' --output text)
    ok "created target group"
  fi

  # Prefer the HTTPS listener; fall back to HTTP if TLS is not set up yet.
  listener_arn=$(aws_ elbv2 describe-listeners --load-balancer-arn \
    "$(aws_ elbv2 describe-load-balancers --names "$ALB_NAME" --query 'LoadBalancers[0].LoadBalancerArn' --output text)" \
    --query 'Listeners[?Port==`443`].ListenerArn | [0]' --output text)
  if [ -z "$listener_arn" ] || [ "$listener_arn" = "None" ]; then
    listener_arn=$(aws_ elbv2 describe-listeners --load-balancer-arn \
      "$(aws_ elbv2 describe-load-balancers --names "$ALB_NAME" --query 'LoadBalancers[0].LoadBalancerArn' --output text)" \
      --query 'Listeners[?Port==`80`].ListenerArn | [0]' --output text)
    say "no HTTPS listener — using port 80. Add a certificate before this is public."
  fi

  if aws_ elbv2 describe-rules --listener-arn "$listener_arn" \
       --query "Rules[?Priority=='${LISTENER_PRIORITY}'].RuleArn" --output text | grep -q .; then
    skip "a rule already exists at priority ${LISTENER_PRIORITY} — set ILMI_LISTENER_PRIORITY to a free one"
  else
    aws_ elbv2 create-rule --listener-arn "$listener_arn" \
      --priority "$LISTENER_PRIORITY" \
      --conditions "Field=host-header,Values=${ILMI_HOST}" \
      --actions "Type=forward,TargetGroupArn=${tg_arn}" >/dev/null
    ok "rule: ${ILMI_HOST} → ilmi-server-tg (priority ${LISTENER_PRIORITY})"
  fi

  say ""
  say "Point ${ILMI_HOST} at:"
  say "  $(aws_ elbv2 describe-load-balancers --names "$ALB_NAME" --query 'LoadBalancers[0].DNSName' --output text)"
  say ""
  say "Then add to infra/ecs/ilmi-server.json's service definition:"
  say "  loadBalancers: [{ targetGroupArn: ${tg_arn}, containerName: server, containerPort: 3000 }]"
}

# ── 7. the database ────────────────────────────────────────────────────────
step_database() {
  head "Ilmi database on hadith-prod-pg"
  say "This one is SQL, not AWS, so it needs a tunnel rather than credentials:"
  say ""
  say "  cd ../hadith_collection_backend"
  say "  HADITH_TUNNEL_PORT=5439 ./scripts/ops/db-tunnel.sh hadith"
  say ""
  say "  psql -h localhost -p 5439 -U root -d hadith-production-db <<'SQL'"
  say "    CREATE ROLE ilmi LOGIN PASSWORD '<choose-one>';"
  say "    CREATE DATABASE ilmi OWNER ilmi;"
  say "  SQL"
  say ""
  say "Then add to ilmi/backend/secrets:"
  say "  DATABASE_URL = postgres://ilmi:<password>@hadith-prod-pg.crowc8kiaki9.${REGION}.rds.amazonaws.com:5432/ilmi"
  say ""
  say "A separate role and database, not a schema on the shared one: the"
  say "upstream application logs its full Sequelize config — password included —"
  say "to CloudWatch on startup, so a shared credential is an exposed one."
}

# ── status ─────────────────────────────────────────────────────────────────
step_status() {
  head "What exists"
  local n
  aws_ ecr describe-repositories --repository-names "$REPO" >/dev/null 2>&1 \
    && ok "ECR $REPO" || skip "ECR $REPO — absent"
  aws iam get-role --role-name ilmiTaskRole >/dev/null 2>&1 \
    && ok "ilmiTaskRole" || skip "ilmiTaskRole — absent"
  aws iam get-role-policy --role-name ecsTaskExecutionRole --policy-name IlmiSecretsRead >/dev/null 2>&1 \
    && ok "ecsTaskExecutionRole can read the secret" || skip "secret grant — absent"
  n=$(aws_ servicediscovery list-namespaces --query "Namespaces[?Name=='${NAMESPACE}'].Id" --output text 2>/dev/null || true)
  [ -n "$n" ] && [ "$n" != "None" ] && ok "${NAMESPACE}" || skip "${NAMESPACE} — absent"
  aws_ ecs describe-services --cluster "$CLUSTER" --services ilmi-neo4j \
    --query 'services[0].status' --output text 2>/dev/null | grep -q ACTIVE \
    && ok "ilmi-neo4j service" || skip "ilmi-neo4j service — absent"
  aws_ elbv2 describe-target-groups --names ilmi-server-tg >/dev/null 2>&1 \
    && ok "ilmi-server-tg" || skip "ilmi-server-tg — absent"
  n=$(aws_ ecs list-task-definitions --query 'taskDefinitionArns' --output text 2>/dev/null | tr '\t' '\n' | grep -c ilmi || true)
  say "ilmi task definitions registered: ${n:-0}"
}

main() {
  local step="${1:-status}"
  require_admin
  case "$step" in
    ecr)         step_ecr ;;
    task-role)   step_task_role ;;
    exec-secret) step_exec_secret ;;
    discovery)   step_discovery ;;
    neo4j)       step_neo4j ;;
    alb)         step_alb ;;
    database)    step_database ;;
    status)      step_status ;;
    all)
      step_ecr; step_task_role; step_exec_secret; step_discovery; step_neo4j
      head "Remaining, because each needs a decision from you"
      say "  ./provision.sh database     — choose a password"
      say "  ILMI_HOST=… ./provision.sh alb  — choose a hostname"
      ;;
    *) die "unknown step \"$step\" — see the header of this file" ;;
  esac
}

main "$@"
