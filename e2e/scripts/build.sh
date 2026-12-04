#!/usr/bin/env bash
# Production build of Keating for the browser suite. Every NotOrganic address points at the
# loopback fixture authority, so the bundle cannot reach notorganic.info even if a route is missed.
# Usage: e2e/scripts/build.sh [repo-root]   (run through hrun on fedora)
set -euo pipefail
ROOT=${1:-$(cd "$(dirname "$0")/../.." && pwd)}
AUTHORITY=${KEATING_E2E_BUILD_AUTHORITY:-http://127.0.0.1:45862}
TARGET=${KEATING_E2E_BUILD_TARGET:-app}
# Railway sets KEATING_PRECOMPRESS_ASSETS=true in Dockerfile.web (from 7d4e8f82); opt in with KEATING_E2E_PRECOMPRESS=1.
PRECOMPRESS=${KEATING_E2E_PRECOMPRESS:-}
# Analytics privacy checks (KQ-014/KQ-018) need PostHog on with a fixture token; the suite intercepts /ingest. Opt in with KEATING_E2E_POSTHOG=1.
POSTHOG=${KEATING_E2E_POSTHOG:-}
cd "$ROOT/web"
# Drop any inherited VITE_/NOTORGANIC_/KEATING_ values (devenv points them at production).
for v in $(env | grep -oE '^(VITE_[A-Z0-9_]*|NOTORGANIC_[A-Z0-9_]*|KEATING_[A-Z0-9_]*)' || true); do unset "$v"; done
export KEATING_WEB_BUILD_TARGET=$TARGET
[ "$PRECOMPRESS" = 1 ] && export KEATING_PRECOMPRESS_ASSETS=true
export VITE_NOTORGANIC_ENABLED=true
export VITE_NOTORGANIC_CHECKOUT_ENABLED=false
export VITE_NOTORGANIC_SUBSCRIPTION_CATALOG=
export VITE_NOTORGANIC_PUBLIC_ISSUER=$AUTHORITY
export VITE_NOTORGANIC_AUTHORIZATION_URL=$AUTHORITY/authorize
export VITE_NOTORGANIC_ACCOUNT_URL=$AUTHORITY/account
export VITE_NOTORGANIC_MAX_COST_MICROUSD=100000
export VITE_KEATING_JUDGEMENT_SAME_ORIGIN=false
export VITE_POSTHOG_DISABLED=true
export VITE_POSTHOG_PROJECT_TOKEN=
if [ "$POSTHOG" = 1 ]; then
  export VITE_POSTHOG_DISABLED=false VITE_POSTHOG_PROJECT_TOKEN=phc_keating_e2e_fixture VITE_POSTHOG_SESSION_REPLAY=true VITE_POSTHOG_HOST=http://127.0.0.1:9
fi
export VITE_KEATING_GUN_PEERS=
export VITE_GT_API_KEY=
export NODE_OPTIONS="${NODE_OPTIONS:-} --dns-result-order=ipv4first --max-old-space-size=6144"
bun run build
# Record whether the build matches its commit: uncommitted changes make the stamp say "dirty".
DIRTY=$(git -C "$ROOT" status --porcelain --untracked-files=normal | wc -l)
TREE=clean; [ "$DIRTY" -eq 0 ] || TREE="dirty:$DIRTY"
echo "built $(git -C "$ROOT" rev-parse HEAD) tree=$TREE target=$TARGET authority=$AUTHORITY precompress=${PRECOMPRESS:-0} posthog=${POSTHOG:-0}" > "$ROOT/web/.output/e2e-build.txt"
