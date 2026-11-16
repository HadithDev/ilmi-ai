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
# design — run this with an admin profile:
#
#   AWS_PROFILE=admin ./infra/aws/fix-oidc-trust.sh
#   ./infra/aws/fix-oidc-trust.sh my-admin-profile
#
# Idempotent: it re-applies the same document, and says so if nothing changes.
#
set -uo pipefail

ROLE="githubActionsDeployRole"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
POLICY="$HERE/oidc-trust-policy.json"
PROFILE="${1:-${AWS_PROFILE:-}}"

if [ -z "$PROFILE" ]; then
  echo "No profile given. Pass one as \$1 or set AWS_PROFILE." >&2
  echo "Configured profiles:" >&2
  grep -E '^\[' ~/.aws/credentials 2>/dev/null | tr -d '[]' | sed 's/^/  /' >&2
  exit 2
fi

[ -f "$POLICY" ] || { echo "Missing $POLICY" >&2; exit 1; }
python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$POLICY" \
  || { echo "$POLICY is not valid JSON" >&2; exit 1; }

echo "Role:    $ROLE"
echo "Profile: $PROFILE"
echo

before=$(aws iam get-role --profile "$PROFILE" --role-name "$ROLE" \
  --query 'Role.AssumeRolePolicyDocument' --output json 2>&1)
if [ $? -ne 0 ]; then
  echo "Could not read the role:" >&2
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

old = subs(json.load(open("/tmp/ilmi-trust-before.json")))
new = subs(json.load(open(sys.argv[1])))
lost = old - new
if lost:
    print("REFUSING: this would stop trusting %s" % ", ".join(sorted(lost)))
    print("The role is shared. Add to oidc-trust-policy.json rather than replacing it.")
    sys.exit(1)
if not new - old:
    print("Already trusted. Nothing to change.")
    sys.exit(3)
print("Adding: %s" % ", ".join(sorted(new - old)))
PY
rc=$?
rm -f /tmp/ilmi-trust-before.json
[ $rc -eq 3 ] && exit 0
[ $rc -ne 0 ] && exit 1

aws iam update-assume-role-policy --profile "$PROFILE" \
  --role-name "$ROLE" --policy-document "file://$POLICY" \
  || { echo "Update failed." >&2; exit 1; }

echo
echo "Applied. Now re-run the workflow — it has workflow_dispatch, so no new commit is needed:"
echo "  https://github.com/HadithDev/ilmi-ai/actions/workflows/deploy.yml"
