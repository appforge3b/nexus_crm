#!/usr/bin/env sh
# Copies staging's secrets from Infisical (environment "staging") to the staging site and the staging sending job,
# both in the staging Cloudflare account. Run by the owner, signed in to Infisical and to Wrangler:
#
#   infisical run --env=staging -- sh scripts/push-staging-secrets.sh
#
# Infisical's staging environment must hold CLOUDFLARE_ACCOUNT_ID (the staging account's id) and every name below.
# Each value goes from the environment straight into Wrangler on its standard input: nothing is printed, nothing is
# written to a file. Run it again after changing a value in Infisical; existing secrets are replaced.
set -eu

# Wrangler remembers the last Pages account in its cache, and for Pages secrets that cached account wins over
# CLOUDFLARE_ACCOUNT_ID. An empty cache of our own makes every call use the account from the environment.
WRANGLER_CACHE_DIR=$(mktemp -d)
export WRANGLER_CACHE_DIR
trap 'rm -rf "$WRANGLER_CACHE_DIR"' EXIT

PROJECT=nexus-scrm-staging
SITE="GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET COOKIE_SECRET SUPER_ADMIN_EMAILS GMAIL_CLIENT_ID GMAIL_CLIENT_SECRET MAILBOX_KEY"
JOB="MAILBOX_KEY GMAIL_CLIENT_ID GMAIL_CLIENT_SECRET"

value() { eval "printf '%s' \"\${$1:-}\""; }

missing=""
for name in CLOUDFLARE_ACCOUNT_ID $SITE; do
  [ -n "$(value "$name")" ] || missing="$missing $name"
done
if [ -n "$missing" ]; then
  echo "Missing in this environment:$missing. Add them to Infisical's staging environment. Nothing was changed." >&2
  exit 1
fi

# Only the staging account holds the staging database (its id is in wrangler.toml [env.preview]), so this fails in
# the production account or any other.
if ! npx wrangler d1 info nexus-scrm-staging --env preview >/dev/null 2>&1; then
  echo "CLOUDFLARE_ACCOUNT_ID is not the staging account: it has no nexus-scrm-staging database with the staging id. Nothing was changed." >&2
  exit 1
fi

for name in $SITE; do
  value "$name" | npx wrangler pages secret put "$name" --project-name "$PROJECT" --env preview >/dev/null
  echo "ok    site secret $name"
done
for name in $JOB; do
  value "$name" | npx wrangler secret put "$name" --config jobs/wrangler.toml --env staging >/dev/null
  echo "ok    job secret $name"
done
echo "Done. Deploy (or redeploy) the site and the job so they use the new values."
