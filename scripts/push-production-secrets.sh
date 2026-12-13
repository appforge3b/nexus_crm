#!/usr/bin/env sh
# Copies the mailbox secrets from Infisical (environment "prod") to the production site (Pages project nexus-scrm)
# and the production sending job (nexus-jobs), both in the production Cloudflare account. Run by the owner, signed in
# to Infisical and to Wrangler:
#
#   npm run production:push-secrets
#
# Only the three names the mailbox needs are copied. The site's other secrets (COOKIE_SECRET, GOOGLE_CLIENT_ID,
# GOOGLE_CLIENT_SECRET, SUPER_ADMIN_EMAILS) are left as they are on purpose: a new COOKIE_SECRET signs everyone out,
# and a wrong Google client stops sign-in. Change those by hand, one at a time, when you mean to.
#
# MAILBOX_KEY must be the same on the site and the job (the site encrypts mailbox tokens with it, the job decrypts
# them), which is why both get it from the same place. Each value goes from the environment straight into Wrangler on
# its standard input: nothing is printed, nothing is written to a file. Existing secrets with these names are replaced.
set -eu

# Wrangler remembers the last Pages account in its cache, and for Pages secrets that cached account wins over
# CLOUDFLARE_ACCOUNT_ID. An empty cache of our own makes every call use the account from the environment.
WRANGLER_CACHE_DIR=$(mktemp -d)
export WRANGLER_CACHE_DIR
trap 'rm -rf "$WRANGLER_CACHE_DIR"' EXIT

PROJECT=nexus-scrm
SITE="GMAIL_CLIENT_ID GMAIL_CLIENT_SECRET MAILBOX_KEY"
JOB="MAILBOX_KEY GMAIL_CLIENT_ID GMAIL_CLIENT_SECRET"

value() { eval "printf '%s' \"\${$1:-}\""; }

missing=""
for name in CLOUDFLARE_ACCOUNT_ID $SITE; do
  [ -n "$(value "$name")" ] || missing="$missing $name"
done
if [ -n "$missing" ]; then
  echo "Missing in this environment:$missing. Add them to Infisical's prod environment. Nothing was changed." >&2
  exit 1
fi

# Only the production account holds the production database (its id is in wrangler.toml's top level), so this fails
# in the staging account or any other.
if ! npx wrangler d1 info nexus-scrm >/dev/null 2>&1; then
  echo "CLOUDFLARE_ACCOUNT_ID is not the production account: it has no nexus-scrm database with the production id. Nothing was changed." >&2
  exit 1
fi

for name in $SITE; do
  value "$name" | npx wrangler pages secret put "$name" --project-name "$PROJECT" >/dev/null
  echo "ok    site secret $name"
done
for name in $JOB; do
  value "$name" | npx wrangler secret put "$name" --config jobs/wrangler.toml --env="" >/dev/null
  echo "ok    job secret $name"
done
echo "Done. Redeploy the site and the job so they use the new values."
