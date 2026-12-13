#!/usr/bin/env sh
# Run first by each deploy job in .github/workflows/deploy.yml. Stops the job before anything is deployed when the
# GitHub environment's secrets are missing or Cloudflare refuses the token, naming what to fix. Prints no secret,
# no account name and no email: only "ok" or what is missing. This repository's logs are public.
#
#   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... sh scripts/deploy-preflight.sh staging
set -eu
environment=${1:-}
case "$environment" in
  staging | production) ;;
  *) echo "Usage: sh scripts/deploy-preflight.sh staging|production" >&2; exit 2 ;;
esac

missing=""
[ -n "${CLOUDFLARE_API_TOKEN:-}" ] || missing="$missing CLOUDFLARE_API_TOKEN"
[ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ] || missing="$missing CLOUDFLARE_ACCOUNT_ID"
if [ -n "$missing" ]; then
  echo "::error::The GitHub environment \"$environment\" is missing the secret(s):$missing. Add them in Settings > Environments > $environment (see docs/OPERATOR_GUIDE.md, Deploying). Nothing was deployed."
  exit 1
fi
case "$CLOUDFLARE_ACCOUNT_ID" in
  *[!0-9a-fA-F]* | "") echo "::error::CLOUDFLARE_ACCOUNT_ID in the \"$environment\" environment is not a Cloudflare account id (32 hex characters). Nothing was deployed."; exit 1 ;;
esac

# Ask Cloudflare whether the token is active. User tokens and account-owned tokens are checked at different addresses.
verify() {
  curl -sS --max-time 20 -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" "$1" 2>/dev/null | grep -q '"status":"active"'
}
if verify "https://api.cloudflare.com/client/v4/user/tokens/verify" \
  || verify "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/tokens/verify"; then
  echo "ok    Cloudflare accepts the \"$environment\" token"
else
  echo "::error::Cloudflare does not accept CLOUDFLARE_API_TOKEN in the \"$environment\" environment (missing, expired, revoked or for another account). Nothing was deployed."
  exit 1
fi
