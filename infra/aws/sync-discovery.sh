#!/bin/bash
#
# Point the ilmi.internal A records at the hosts their containers actually run on.
#
#   ./infra/aws/sync-discovery.sh            # sync every service
#   ./infra/aws/sync-discovery.sh --check    # report drift, change nothing
#   ./infra/aws/sync-discovery.sh neo4j      # one service only
#   ./infra/aws/sync-discovery.sh redis --check
#
# ---------------------------------------------------------------------------
# Why this exists
#
# The Ilmi task definitions address their datastores by hostname AND a fixed
# port — bolt://neo4j.ilmi.internal:7687, redis.ilmi.internal:6379 — which
# needs a Cloud Map A record.
#
# ECS service discovery cannot maintain those records. In bridge network mode
# ECS only supports SRV records, because it assumes the host port is dynamic.
# Ours are fixed, so an A record is correct — but it has to be registered by
# hand.
#
# Which means a record can go stale three ways:
#   * the container is placed on a different instance than last time
#   * the Auto Scaling group replaces the instance
#   * the cluster scales out and the container moves
#
# A stale record fails as a CONNECTION TIMEOUT, not a DNS error, which reads
# like the datastore being down rather than the name pointing at the wrong
# machine. Run this after starting a datastore, and after any instance
# replacement.
#
# ⚠️ Resolving is not the same as reaching. The node security group
# (sg-07bfa9b7dc305e18a) does not admit 7687 or 6379 from itself, so if the
# cluster ever runs more than one node and the server lands on a different one
# than the datastore, this script will cheerfully publish a correct address
# that refuses connections. See infra/ecs/README.md.
#
# Requires: servicediscovery:RegisterInstance, servicediscovery:GetInstance,
#           ecs:ListTasks, ecs:DescribeTasks, ecs:DescribeContainerInstances,
#           ec2:DescribeInstances
# ---------------------------------------------------------------------------

set -euo pipefail

AWS_BIN="${AWS_BIN:-aws}"
command -v "$AWS_BIN" >/dev/null 2>&1 || AWS_BIN="$HOME/aws-cli/aws"
export AWS_DEFAULT_REGION="${AWS_REGION:-us-east-2}"
export AWS_DEFAULT_OUTPUT=text

CLUSTER="${CLUSTER:-hadith-cluster}"

# Cloud Map service ids in the ilmi.internal namespace (ns-sejup5lxynvwwt3f).
# Kept here rather than looked up by name: a typo in a name silently creates
# nothing, whereas a wrong id fails loudly.
sd_service_id() {
  case "$1" in
    neo4j) echo "srv-ein7hmvsmxp7zve7" ;;
    redis) echo "srv-zmsiam3ukjpe3udt" ;;
    *)     return 1 ;;
  esac
}

ALL_SERVICES="neo4j redis"

# ── argument parsing ────────────────────────────────────────────────────────
CHECK_ONLY=false
WANTED=""
for arg in "$@"; do
  case "$arg" in
    --check) CHECK_ONLY=true ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    -*) echo "unknown flag: $arg" >&2; exit 2 ;;
    *)
      sd_service_id "$arg" >/dev/null 2>&1 || {
        echo "unknown service: $arg (known: $ALL_SERVICES)" >&2; exit 2; }
      WANTED="$WANTED $arg"
      ;;
  esac
done
[ -n "$WANTED" ] || WANTED="$ALL_SERVICES"

die() { echo "ERROR: $*" >&2; exit 1; }

DRIFTED=0
SKIPPED=0

sync_one() {
  local name="$1"
  local ecs_service="ilmi-$name"
  local sd_id; sd_id=$(sd_service_id "$name")
  local sd_instance="$name-host"

  echo "── $name.ilmi.internal ──"

  local task
  task=$("$AWS_BIN" ecs list-tasks --cluster "$CLUSTER" --service-name "$ecs_service" \
          --desired-status RUNNING --query 'taskArns[0]' --output text 2>/dev/null || echo None)

  if [ "$task" = "None" ] || [ -z "$task" ]; then
    echo "   not running — nothing to point at."
    echo "   start it:  aws ecs update-service --cluster $CLUSTER --service $ecs_service --desired-count 1"
    SKIPPED=$((SKIPPED + 1))
    return 0
  fi

  local ci ec2 ip
  ci=$("$AWS_BIN" ecs describe-tasks --cluster "$CLUSTER" --tasks "$task" \
        --query 'tasks[0].containerInstanceArn' --output text)
  ec2=$("$AWS_BIN" ecs describe-container-instances --cluster "$CLUSTER" --container-instances "$ci" \
        --query 'containerInstances[0].ec2InstanceId' --output text)
  ip=$("$AWS_BIN" ec2 describe-instances --instance-ids "$ec2" \
        --query 'Reservations[0].Instances[0].PrivateIpAddress' --output text)

  [ -n "$ip" ] && [ "$ip" != "None" ] || die "could not resolve the private IP of $ec2"

  local current
  current=$("$AWS_BIN" servicediscovery get-instance --service-id "$sd_id" \
             --instance-id "$sd_instance" --query 'Instance.Attributes.AWS_INSTANCE_IPV4' \
             --output text 2>/dev/null || echo "none")

  echo "   runs on       : $ec2 ($ip)"
  echo "   DNS points at : $current"

  if [ "$current" = "$ip" ]; then
    echo "   in sync"
    return 0
  fi

  DRIFTED=$((DRIFTED + 1))

  if $CHECK_ONLY; then
    echo "   OUT OF SYNC" >&2
    return 0
  fi

  "$AWS_BIN" servicediscovery register-instance \
    --service-id "$sd_id" \
    --instance-id "$sd_instance" \
    --attributes AWS_INSTANCE_IPV4="$ip" \
    --query 'OperationId' --output text >/dev/null

  echo "   updated -> $ip"
}

for s in $WANTED; do
  sync_one "$s"
done

echo
if [ "$DRIFTED" -eq 0 ]; then
  echo "all checked records in sync ($SKIPPED not running)"
  exit 0
fi

if $CHECK_ONLY; then
  echo "$DRIFTED record(s) out of sync — run without --check to fix" >&2
  exit 1
fi

echo "$DRIFTED record(s) updated ($SKIPPED not running)"
