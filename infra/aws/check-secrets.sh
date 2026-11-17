#!/usr/bin/env bash
# Check that ilmi/backend/secrets holds every key the task definitions ask for.
#
# Prints KEY NAMES AND LENGTHS ONLY. It never prints a secret value, so its
# output is safe to paste into a chat, a ticket or a terminal someone is
# sharing. Read the python below before trusting that claim.
#
# Why this exists: ECS resolves `secrets[]` at task start. A missing key fails
# the task with `ResourceInitializationError: unable to pull secrets ...` and
# the task never produces an application log, so the failure looks like a
# networking or image problem rather than a missing key. Checking first is
# minutes cheaper than reading that error.
#
# Needs secretsmanager:GetSecretValue. The `claude-readonly` user is denied it
# by `claude-migration-deny`, deliberately — run this with credentials that have it:
#
#   ./infra/aws/check-secrets.sh
#   ./infra/aws/check-secrets.sh some-profile   # only to override the default
#
set -uo pipefail

PROFILE="${1:-${AWS_PROFILE:-}}"
REGION="${AWS_REGION:-us-east-2}"
SECRET="${ILMI_SECRET_ID:-ilmi/backend/secrets}"

# No profile is not an error. `aws login` writes a [default] profile whose
# session can be the most privileged identity on the machine, so demanding
# --profile sends you hunting for a name that was never configured. Fall
# through to the default chain and say which identity is about to act.
#
# A function, not an array. macOS ships bash 3.2, where `set -u` treats the
# expansion of an EMPTY array as an unbound variable — so `"${ARGS[@]}"` with
# no profile aborts the script, and the abort gets misreported as missing
# credentials. This has no empty-expansion case at all.
aws_() {
  if [ -n "$PROFILE" ]; then
    command aws --profile "$PROFILE" "$@"
  else
    command aws "$@"
  fi
}

if ! WHO=$(aws_ sts get-caller-identity --query Arn --output text 2>&1); then
  echo "No usable AWS credentials${PROFILE:+ for profile '$PROFILE'}:" >&2
  echo "  $WHO" | head -2 >&2
  echo "Either run \`aws login\`, or pass a configured profile. Configured:" >&2
  grep -E '^\[' ~/.aws/credentials 2>/dev/null | tr -d '[]' | sed 's/^/  /' >&2
  exit 2
fi
echo "acting as: $WHO"
case "$WHO" in
  *:root) echo "  ⚠️  this is the account ROOT identity — it can do anything, including"
          echo "      things this script does not intend. Prefer an admin IAM user." ;;
esac

json=$(aws_ secretsmanager get-secret-value \
  --region "$REGION" --secret-id "$SECRET" \
  --query SecretString --output text 2>&1)

if [ $? -ne 0 ] || [ "${json:0:1}" != "{" ]; then
  echo "Could not read $SECRET as $WHO:" >&2
  echo "$json" | head -3 >&2
  exit 1
fi

printf '%s' "$json" | python3 - <<'PY'
import json, sys

# Keys the registered task definitions resolve from this secret. Keep in step
# with infra/ecs/*.json — a key added to a task definition and not to this list
# will pass the check and then fail the task.
NEEDED = {
    "NEO4J_AUTH":         "ilmi-neo4j        — the whole string, as neo4j/<password>",
    "NEO4J_PASSWORD":     "ilmi-server, ilmi-ingest, ilmi-enrich",
    "DATABASE_URL":       "ilmi-server, ilmi-migrate",
    "SESSION_SECRET":     "ilmi-server       — min 32 chars",
    "OPENROUTER_API_KEY": "ilmi-server, ilmi-enrich  — chat AND embeddings",
}

# Not needed, and deliberately not listed: ANTHROPIC_API_KEY. Read only when
# LLM_PROVIDER=anthropic, which nothing sets. It appears under "also present,
# unused" if you keep it in the secret, which is fine.

d = json.load(sys.stdin)
have = set(d)
missing = []

print()
for k in sorted(NEEDED):
    if k in have:
        state = "present (%d chars)" % len(str(d[k]))
    else:
        state = "MISSING"
        missing.append(k)
    print("  %-20s %-20s %s" % (k, state, NEEDED[k]))

extra = sorted(have - set(NEEDED))
if extra:
    print("\n  also present, unused by any task definition: %s" % ", ".join(extra))

print()
auth = str(d.get("NEO4J_AUTH", ""))
if not auth:
    print("  NEO4J_AUTH       missing")
elif auth.startswith("neo4j/"):
    print("  NEO4J_AUTH       correct form (neo4j/...)")
else:
    print("  NEO4J_AUTH       WRONG FORM - must be neo4j/<password>, not the password alone")

# NEO4J_AUTH and NEO4J_PASSWORD describe one database from two sides: the
# server container sets its own password from the first, every client
# authenticates with the second. They drifting apart is the single most likely
# cause of Neo4j.ClientError.Security.Unauthorized across the whole system.
pw = str(d.get("NEO4J_PASSWORD", ""))
if auth.startswith("neo4j/") and pw:
    if auth[len("neo4j/"):] == pw:
        print("  NEO4J_*          agree")
    else:
        print("  NEO4J_*          DISAGREE - NEO4J_AUTH's password is not NEO4J_PASSWORD;"
              " clients will get Unauthorized")

s = str(d.get("SESSION_SECRET", ""))
print("  SESSION_SECRET   %d chars%s" % (len(s), "" if len(s) >= 32 else "  TOO SHORT - needs >= 32"))

db = str(d.get("DATABASE_URL", ""))
if db:
    ok = db.startswith("postgres://") or db.startswith("postgresql://")
    print("  DATABASE_URL     %s" % ("looks like a postgres URL" if ok
                                     else "does NOT start with postgres:// - probably wrong"))

ork = str(d.get("OPENROUTER_API_KEY", ""))
if ork:
    print("  OPENROUTER_API_KEY %s" % ("has the sk-or- prefix" if ork.startswith("sk-or-")
                                       else "does NOT start with sk-or- - probably not an OpenRouter key"))

print()
if missing:
    print("  %d missing: %s" % (len(missing), ", ".join(missing)))
    sys.exit(1)
print("  All six present.")
PY
