#!/usr/bin/env sh
# The checks after every deploy of the NEXUS business app (nexus-scrm), against one address. Reads only, signs in as
# nobody and needs no secret. Exits 1 if any check fails. .github/workflows/deploy.yml runs it after each deploy.
#
#   sh scripts/smoke.sh https://staging.nexus.snilld.in [expected short commit]
#   sh scripts/smoke.sh https://nexus.snilld.in 1a2b3c4
#   sh scripts/smoke.sh http://localhost:8788
#
# With an expected commit it waits (up to SMOKE_TRIES x 5 seconds) until the site serves that build, because a new
# deploy can take a few seconds to answer everywhere.
set -eu
base=${1:-}
expected=${2:-}
case "$base" in
  https://* | http://localhost:* | http://127.0.0.1:*) base=${base%/} ;;
  *) echo "Usage: sh scripts/smoke.sh https://<host> [short commit]" >&2; exit 2 ;;
esac
tries=${SMOKE_TRIES:-24}
failed=0

status() {
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$@" 2>/dev/null) || true
  echo "${code:-000}"
}
check() {
  if [ "$3" = "$2" ]; then echo "ok    $1"; else echo "FAIL  $1: expected $2, got $3"; failed=1; fi
}
served_commit() {
  curl -sS --max-time 20 "$base/" 2>/dev/null | sed -n 's/.*<meta name="nexus-build" content="\([^"]*\)">.*/\1/p' | head -n 1
}

# The new build: wait for it when we know which one it should be.
commit=$(served_commit || true)
if [ -n "$expected" ]; then
  i=1
  while [ "$commit" != "$expected" ] && [ "$i" -lt "$tries" ]; do
    sleep 5
    i=$((i + 1))
    commit=$(served_commit || true)
  done
  check "serves build $expected" "$expected" "${commit:-none}"
else
  echo "info  serves build ${commit:-none}"
fi

# The app itself.
check "home page" 200 "$(status "$base/")"
if curl -sS --max-time 20 "$base/" 2>/dev/null | grep -q '<div id="app"></div>'; then echo "ok    home page is the app"; else echo "FAIL  home page is not the app"; failed=1; fi
# The business app, not the demo: without this mark the page runs the browser-only demo, with no sign-in.
mode=$(curl -sS --max-time 20 "$base/" 2>/dev/null | sed -n 's/.*<meta name="nexus-mode" content="\([^"]*\)">.*/\1/p' | head -n 1)
check "page is the business app" business "${mode:-none}"
check "version.json" 200 "$(status "$base/version.json")"
# The API, signed out. 401 (not 500) also shows the database is connected: the server checks that before the session.
check "signed-out /api/me" 401 "$(status "$base/api/me")"
check "signed-out /api/data" 401 "$(status "$base/api/data")"
# A change sent from another site is refused before anything else.
check "POST from another origin" 403 "$(status -X POST -H 'content-type: application/json' -H 'origin: https://example.com' -d '{}' "$base/api/changes")"
# The local-only sign-in must not exist on a deployed site.
case "$base" in
  https://*) check "dev sign-in is off" 404 "$(status "$base/auth/dev?email=smoke@example.com")" ;;
esac
exit "$failed"
