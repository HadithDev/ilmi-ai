#!/usr/bin/env bash
# Let this repository's GitHub Actions assume githubActionsDeployRole.
#
# The role is shared with the two Hadith Translation repositories and its trust
# policy names them explicitly. `HadithDev/ilmi-ai` was never added, so every
# push to main failed at `aws-actions/configure-aws-credentials` — the first
# step of the build job, before any Docker work. The symptom is an unassumable
# role, which reads as a GitHub or OIDC-provider problem rather than a missing
# entry in a list, so it is worth checking the trust policy first.
#
# Needs iam:UpdateAssumeRolePolicy. `claude-readonly` does not have it, by
# design — run this with credentials that have it:
#
#   ./infra/aws/fix-oidc-trust.sh
#   ./infra/aws/fix-oidc-trust.sh some-profile   # only to override the default
#
# Idempotent: it re-applies the same document, and says so if nothing changes.
#
set -uo pipefail

ROLE="githubActionsDeployRole"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
POLICY="$HERE/oidc-trust-policy.json"
PROFILE="${1:-${AWS_PROFILE:-}}"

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

[ -f "$POLICY" ] || { echo "Missing $POLICY" >&2; exit 1; }
python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$POLICY" \
  || { echo "$POLICY is not valid JSON" >&2; exit 1; }

echo "Role:    $ROLE"
echo

before=$(aws_ iam get-role --role-name "$ROLE" \
  --query 'Role.AssumeRolePolicyDocument' --output json 2>&1)
if [ $? -ne 0 ]; then
  echo "Could not read $ROLE as $WHO:" >&2
  echo "$before" | head -3 >&2
  exit 1
fi

echo "Trusted now:"
printf '%s' "$before" | python3 -c '
import json, sys
d = json.load(sys.stdin)
for st in d.get("Statement", []):
    subs = st.get("Condition", {}).get("StringLike", {}).get(
        "token.actions.githubusercontent.com:sub", [])
    for s in ([subs] if isinstance(subs, str) else subs):
        print("  " + s)
'
echo
echo "Trusted after:"
python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
for st in d.get("Statement", []):
    subs = st.get("Condition", {}).get("StringLike", {}).get(
        "token.actions.githubusercontent.com:sub", [])
    for s in ([subs] if isinstance(subs, str) else subs):
        print("  " + s)
' "$POLICY"
echo

# Refuse to shrink the list. The role is shared; dropping a repository here
# breaks that repository's deploys, and the breakage shows up only on its next
# push, which may be days later and will look unrelated to this change.
printf '%s' "$before" > /tmp/ilmi-trust-before.json
python3 - "$POLICY" <<'PY'
import json, sys

def subs(doc):
    out = set()
    for st in doc.get("Statement", []):
        v = st.get("Condition", {}).get("StringLike", {}).get(
            "token.actions.githubusercontent.com:sub", [])
        out.update([v] if isinstance(v, str) else v)
    return out

import re

# A GitHub OIDC `sub` for this pattern is `repo:OWNER/REPO:<ref-or-*>`. Owner
# and repo names cannot contain `@`, so an entry carrying one — which is what
# a console form filled with repository_id / repository_owner_id produces —
# can never match any token GitHub issues. It is inert, and worth removing:
# left in place it reads as a trusted repository to the next person, who then
# cannot explain why that repository's deploy still fails.
VALID = re.compile(r"^repo:[^/@:]+/[^/@:]+:")

old = subs(json.load(open("/tmp/ilmi-trust-before.json")))
new = subs(json.load(open(sys.argv[1])))
lost = old - new

real_lost = sorted(x for x in lost if VALID.match(x))
inert_lost = sorted(x for x in lost if not VALID.match(x))

if real_lost:
    # The guard that matters: this role is shared, and dropping a working
    # repository breaks *its* next deploy, days later, looking unrelated.
    print("REFUSING: this would stop trusting %s" % ", ".join(real_lost))
    print("The role is shared. Add to oidc-trust-policy.json rather than replacing it.")
    sys.exit(1)

if inert_lost:
    print("Removing entries that can never match a GitHub token:")
    for x in inert_lost:
        print("  %s" % x)
added = sorted(new - old)
if not added and not inert_lost:
    print("Already trusted. Nothing to change.")
    sys.exit(3)
if added:
    print("Adding: %s" % ", ".join(added))
PY
rc=$?
rm -f /tmp/ilmi-trust-before.json
[ $rc -eq 3 ] && exit 0
[ $rc -ne 0 ] && exit 1

aws_ iam update-assume-role-policy \
  --role-name "$ROLE" --policy-document "file://$POLICY" \
  || { echo "Update failed." >&2; exit 1; }

echo
echo "Applied. Now re-run the workflow — it has workflow_dispatch, so no new commit is needed:"
echo "  https://github.com/HadithDev/ilmi-ai/actions/workflows/deploy.yml"
