#!/bin/bash
# Build the nup.run site for one network and deploy it to Cloudflare Pages. GitHub Actions runs this on every
# push to main; run it by hand only to redeploy or to publish a preview.
#   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... ./deploy.sh NETWORK [--branch NAME]
# The token needs Pages edit on the account holding the nup-run project. Branch main is production (nup.run);
# any other branch gets a preview alias. WRANGLER names the wrangler command (default: bunx wrangler@4.172.1).
set -euo pipefail
cd "$(dirname "$0")"
[[ $# -ge 1 ]] || { echo 'usage: ./deploy.sh NETWORK [--branch NAME]' >&2; exit 2; }
network=$1; shift
branch=main
if [[ ${1:-} == --branch ]]; then branch=${2:?branch name}; fi
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}" "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
bash tests/site.sh
out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
./build.sh "$network" "$out"
read -ra wrangler <<< "${WRANGLER:-bunx wrangler@4.172.1}"
WRANGLER_SEND_METRICS=false "${wrangler[@]}" pages deploy "$out" --project-name nup-run --branch "$branch" --commit-dirty=true
