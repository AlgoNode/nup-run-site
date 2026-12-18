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
# shellcheck source=/dev/null
source "networks/$network.env"
out=$(mktemp -d); trap 'rm -rf "$out" "$out.box"' EXIT
./build.sh "$network" "$out"
if [[ -n ${INSTALLER_APP_ID:-} ]]; then
    # A network with an installer registry: never publish dispatchers before the registry approves them.
    [[ $INSTALLER_APP_ID =~ ^[1-9][0-9]*$ ]] || { echo "invalid installer registry" >&2; exit 1; }
    for file in install.sh install.ps1; do
        digest=$(sha256sum "$out/$file" | cut -d" " -f1)
        while read -r host; do
            curl -qfsS --proto "=https" "$host/v2/applications/$INSTALLER_APP_ID/box?name=str:$file" |
                jq -e --arg d "$digest" '(.value|@base64d)==$d' >/dev/null || { echo "approval missing for $file at $host" >&2; exit 1; }
        done < <(python3 bootstrap/render.py "$NETWORK" hosts)
    done
else
    # No installer registry (mainnet): the verified install runs the gate's own script boxes, so nothing on this site
    # needs approval first. The gate's nup-local.html box names the local copy the admins approved (setBootstrap):
    # production refuses a build whose local copy differs from it once it is set.
    digest=$(sha256sum "$out/nup-local.html" | cut -d" " -f1)
    while read -r host; do
        # A missing box (404) is the only state that lets a deploy go ahead unchecked; any other failure stops it.
        code=$(curl -qsS --proto "=https" -o "$out.box" -w '%{http_code}' "$host/v2/applications/$APP_ID/box?name=str:nup-local.html") ||
            { echo "could not read gate $APP_ID at $host" >&2; exit 1; }
        if [[ $code == 404 ]]; then
            echo "gate $APP_ID has no nup-local.html box yet at $host: the admins have not voted the bootstrap scripts" >&2
        elif [[ $code != 200 ]]; then
            echo "gate $APP_ID box read at $host answered HTTP $code" >&2; exit 1
        elif jq -e --arg d "$digest" '(.value|@base64d)==$d' "$out.box" >/dev/null; then
            echo "gate $APP_ID approves this nup-local.html ($digest) at $host"
        elif [[ $branch == main ]]; then
            echo "gate $APP_ID approves another nup-local.html at $host, not $digest" >&2; exit 1
        else
            echo "preview: gate $APP_ID approves another nup-local.html at $host, not $digest" >&2
        fi
    done < <(python3 bootstrap/render.py "$NETWORK" hosts)
fi
read -ra wrangler <<< "${WRANGLER:-bunx wrangler@4.172.1}"
WRANGLER_SEND_METRICS=false "${wrangler[@]}" pages deploy "$out" --project-name nup-run --branch "$branch" --commit-dirty=true
