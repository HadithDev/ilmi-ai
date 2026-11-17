#!/usr/bin/env bash
# Add or replace ONE key in ilmi/backend/secrets, leaving every other key alone.
#
#   ./infra/aws/set-secret-key.sh SESSION_SECRET
#   ./infra/aws/set-secret-key.sh OPENROUTER_API_KEY sk-or-...
#
# Uses whatever credentials the AWS CLI resolves by default, and prints the
# identity before doing anything. Set AWS_PROFILE only when the default is not
# the one you want — the positional arguments here are KEY and VALUE, so a
# profile cannot be passed that way.
#
# With no value, one is generated: 48 url-safe characters. Good for
# SESSION_SECRET, useless for anything a provider issued.
#
# ⚠️ Why a script and not one `aws` command: `put-secret-value` replaces the
# WHOLE secret. A blind put discards every key you did not name — and in this
# secret that is DATABASE_URL, NEO4J_PASSWORD and OPENROUTER_API_KEY, all
# three currently working. So this reads the live JSON, merges one key over
# it, shows you the key names on both sides, and asks before writing.
#
# Never prints a value. Secrets Manager keeps the previous version, so a
# mistake is recoverable — see the note it prints on success.
#
set -uo pipefail

KEY="${1:-}"
VALUE="${2:-}"
PROFILE="${AWS_PROFILE:-}"
REGION="${AWS_REGION:-us-east-2}"
SECRET="${ILMI_SECRET_ID:-ilmi/backend/secrets}"

if [ -z "$KEY" ]; then
  echo "usage: AWS_PROFILE=admin $0 KEY [value]" >&2
  exit 2
fi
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

# Generated rather than asked for, so a weak value is not invented by hand.
# 36 bytes of urandom is 48 base64 characters, comfortably over the 32 that
# `loadEnv` requires of SESSION_SECRET.
if [ -z "$VALUE" ]; then
  VALUE=$(LC_ALL=C tr -dc 'A-Za-z0-9_-' < /dev/urandom | head -c 48)
  echo "Generated a 48-character value for $KEY."
fi

TMP=$(mktemp) || exit 1
trap 'rm -f "$TMP" "$TMP.new"' EXIT

aws_ secretsmanager get-secret-value --region "$REGION" \
  --secret-id "$SECRET" --query SecretString --output text > "$TMP" 2>"$TMP.err"
if [ $? -ne 0 ] || [ ! -s "$TMP" ]; then
  echo "Could not read $SECRET as $WHO:" >&2
  head -3 "$TMP.err" >&2
  rm -f "$TMP.err"
  exit 1
fi
rm -f "$TMP.err"

KEY="$KEY" VALUE="$VALUE" python3 - "$TMP" "$TMP.new" <<'PY'
import json, os, sys

key, value = os.environ["KEY"], os.environ["VALUE"]
cur = json.load(open(sys.argv[1]))

print("\n  keys now:   %s" % ", ".join(sorted(cur)))
action = "replacing" if key in cur else "adding"
print("  %s:  %s (%d chars)" % (action, key, len(value)))

cur[key] = value
json.dump(cur, open(sys.argv[2], "w"), indent=2)
print("  keys after: %s\n" % ", ".join(sorted(cur)))
PY
[ $? -eq 0 ] || exit 1

read -r -p "write this back to $SECRET? [y/N] " ok
case "$ok" in
  y|Y) ;;
  *) echo "aborted, nothing written"; exit 1 ;;
esac

ver=$(aws_ secretsmanager put-secret-value --region "$REGION" \
  --secret-id "$SECRET" --secret-string "file://$TMP.new" \
  --query VersionId --output text) || { echo "write failed" >&2; exit 1; }

echo "written, version $ver"
echo
echo "The previous version is kept as AWSPREVIOUS, so this is reversible:"
echo "  aws secretsmanager update-secret-version-stage --profile $PROFILE --region $REGION \\"
echo "    --secret-id $SECRET --version-stage AWSCURRENT \\"
echo "    --move-to-version-id <previous> --remove-from-version-id $ver"
echo
echo "ECS resolves secrets at task start, so force a new deployment to pick it up:"
echo "  for s in ilmi-server ilmi-ingest; do aws ecs update-service --profile $PROFILE \\"
echo "    --region $REGION --cluster hadith-cluster --service \$s --force-new-deployment; done"
