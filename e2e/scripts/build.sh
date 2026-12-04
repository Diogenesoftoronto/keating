#!/usr/bin/env bash
# Production build of Keating for the browser suite. Every NotOrganic address points at the
# loopback fixture authority, so the bundle cannot reach notorganic.info even if a route is missed.
# Usage: e2e/scripts/build.sh [repo-root]   (run through hrun on fedora)
set -euo pipefail
ROOT=${1:-$(cd "$(dirname "$0")/../.." && pwd)}
AUTHORITY=${KEATING_E2E_BUILD_AUTHORITY:-http://127.0.0.1:45862}
TARGET=${KEATING_E2E_BUILD_TARGET:-app}
cd "$ROOT/web"
# Drop any inherited VITE_/NOTORGANIC_/KEATING_ values (devenv points them at production).
for v in $(env | grep -oE '^(VITE_[A-Z0-9_]*|NOTORGANIC_[A-Z0-9_]*|KEATING_[A-Z0-9_]*)' || true); do unset "$v"; done
export KEATING_WEB_BUILD_TARGET=$TARGET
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
export VITE_KEATING_GUN_PEERS=
export VITE_GT_API_KEY=
export NODE_OPTIONS="${NODE_OPTIONS:-} --dns-result-order=ipv4first --max-old-space-size=6144"
bun run build
echo "built $(git -C "$ROOT" rev-parse HEAD) target=$TARGET authority=$AUTHORITY" > "$ROOT/web/.output/e2e-build.txt"
