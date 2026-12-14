#!/bin/bash
# Build the nup.run site for one network and deploy it to Cloudflare Pages. GitHub Actions runs this on every
# push to main, after a reviewer approves the production environment; run it by hand only to redeploy or to
# publish a preview.
#   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... ./deploy.sh NETWORK [--branch NAME]
# The token needs Pages edit on the account holding the nup-run project. Branch main is production (nup.run);
# any other branch gets a preview alias. WRANGLER names the wrangler command (default: bunx wrangler@4.172.1).
set -euo pipefail
cd "$(dirname "$0")"
[[ $# -ge 1 ]] || { echo 'usage: ./deploy.sh NETWORK [--branch NAME]' >&2; exit 2; }
network=$1; shift
[[ $network =~ ^[a-z][a-z0-9-]*$ ]] || exit 2
branch=main
if [[ ${1:-} == --branch ]]; then branch=${2:?branch name}; fi
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}" "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
bash tests/site.sh
# Never deploy an inactive bootstrap or publish dispatchers before approval.
# shellcheck source=/dev/null
source "networks/$network.env"
[[ ${INSTALLER_APP_ID:-} =~ ^[1-9][0-9]*$ ]] || { echo "installer registry pending deployment" >&2; exit 1; }
out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
./build.sh "$network" "$out"
for file in install.sh install.ps1; do
    digest=$(sha256sum "$out/$file" | cut -d" " -f1)
    for host in "https://$NETWORK-api.algonode.cloud" "https://$NETWORK-api.4160.nodely.dev"; do
        curl -qfsS --proto "=https" "$host/v2/applications/$INSTALLER_APP_ID/box?name=str:$file" |
            jq -e --arg d "$digest" '(.value|@base64d)==$d' >/dev/null || { echo "approval missing for $file at $host" >&2; exit 1; }
    done
done
read -ra wrangler <<< "${WRANGLER:-bunx wrangler@4.172.1}"
WRANGLER_SEND_METRICS=false "${wrangler[@]}" pages deploy "$out" --project-name nup-run --branch "$branch" --commit-dirty=true
