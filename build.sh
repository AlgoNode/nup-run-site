#!/bin/bash
# Build the nup.run static site for one network.
#   ./build.sh NETWORK OUTDIR
# NETWORK names networks/NETWORK.env, which pins UPDATER_VERSION. The installers come from that NodeUp
# GitHub release: its SHA256SUMS must carry a good signature from the release key in keys/, and the archive
# must match it, with a reviewed security backport for v0.5.8.
# Manifests in m/ must be named <sha256 of their bytes>.json.
set -euo pipefail
cd "$(dirname "$0")"
[[ $# -eq 2 || ( $# -eq 3 && $3 == --installers-only ) ]] || { echo 'usage: ./build.sh NETWORK OUTDIR [--installers-only]' >&2; exit 2; }
name=$1 out=$2
[[ $name =~ ^[a-z][a-z0-9-]*$ ]] || exit 2
export LC_ALL=C
release_fingerprint=B13C12D9898E128C1136B022931AB1B112491E63
env=networks/$name.env
[[ -f $env ]] || { echo "no $env" >&2; exit 1; }
# shellcheck source=/dev/null
source "$env"
for v in NETWORK NETWORK_LABEL APP_ID CREATOR MIRROR SITE UPDATER_VERSION ALGOD INDEXER DELEGATION_REGISTRY RETI_REGISTRY; do
    [[ -n ${!v:-} ]] || { echo "$env lacks $v" >&2; exit 1; }
done
[[ $APP_ID =~ ^[0-9]+$ && $CREATOR =~ ^[A-Z2-7]{58}$ && $MIRROR == https://* && $SITE == https://* &&
   $UPDATER_VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $ALGOD == https://* && $INDEXER == https://* &&
   $DELEGATION_REGISTRY =~ ^[0-9]+$ && $RETI_REGISTRY =~ ^[0-9]+$ ]] || { echo "$env has a malformed value" >&2; exit 1; }
version=$UPDATER_VERSION tag=v$UPDATER_VERSION

# Download the release once into .cache/<tag>, then verify it on every build.
cache=.cache/$tag
archive=nodely-updater-$version.tar.gz
mkdir -p "$cache"
for f in "$archive" SHA256SUMS SHA256SUMS.asc; do
    [[ -s $cache/$f ]] || curl -qfsSL --proto '=https' -o "$cache/$f" \
        "https://github.com/AlgoNode/nodely-updater/releases/download/$tag/$f"
done
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
export GNUPGHOME=$work
gpg --no-options --batch --quiet --dearmor < keys/updater-release.asc > "$work/release.gpg"
gpgv --status-fd 1 --keyring "$work/release.gpg" "$cache/SHA256SUMS.asc" "$cache/SHA256SUMS" 2>/dev/null |
    awk -v f="$release_fingerprint" '$2=="VALIDSIG" && $NF==f { ok=1 } END { exit !ok }' ||
    { echo "$tag SHA256SUMS lacks a good release-key signature" >&2; exit 1; }
SHA_ARCHIVE=$(sha256sum "$cache/$archive" | cut -d' ' -f1)
awk -v n="$archive" -v pin="$SHA_ARCHIVE" '$2==n { count++; if ($0!=pin "  " n) bad=1 }
    END { exit (count!=1 || bad) }' "$cache/SHA256SUMS" ||
    { echo "$tag archive does not match signed SHA256SUMS" >&2; exit 1; }
tar -xzf "$cache/$archive" -C "$work"
src=$work/nodely-updater-$version
[[ $(cat "$src/lib/VERSION") == "$version" ]] || { echo "$tag does not carry lib/VERSION $version" >&2; exit 1; }

# Backport mandatory signatures and digest pinning until the next signed NodeUp release.
if [[ $tag == v0.5.8 ]]; then
    patch --quiet --batch --forward --fuzz=0 -p1 -d "$src" < v0.5.8-installer.patch
fi
for f in install-linux.sh install-macos.sh; do grep -q -- '--archive-sha256)' "$src/$f"; done
# shellcheck disable=SC2016
grep -qF '[string]$ArchiveSha256' "$src/install-windows.ps1"

rm -rf "$out"; mkdir -p "$out/m"
abs_out=$(realpath "$out")
fill() {
    sed -e "s|@SHA_ARCHIVE@|$SHA_ARCHIVE|g" -e "s|@SITE@|$SITE|g" -e "s|@NETWORK@|$NETWORK|g" -e "s|@NETWORK_LABEL@|$NETWORK_LABEL|g" \
        -e "s|@APP_ID@|$APP_ID|g" -e "s|@CREATOR@|$CREATOR|g" -e "s|@MIRROR@|$MIRROR|g" -e "s|@VERSION@|$version|g" \
        -e "s|@ALGOD@|$ALGOD|g" -e "s|@REGISTRY@|${INSTALLER_APP_ID:-}|g" -e "s|@SHA_MACOS@|$SHA_MACOS|g" -e "s|@SHA_LINUX@|$SHA_LINUX|g" -e "s|@SHA_WINDOWS@|$SHA_WINDOWS|g" "$1"
}
for f in install-macos.sh install-linux.sh install-windows.ps1; do cp "$src/$f" "$out/$f"; done
SHA_MACOS=$(sha256sum "$out/install-macos.sh" | cut -d' ' -f1)
SHA_LINUX=$(sha256sum "$out/install-linux.sh" | cut -d' ' -f1)
SHA_WINDOWS=$(sha256sum "$out/install-windows.ps1" | cut -d' ' -f1)
fill install.sh.in > "$out/install.sh"
fill install.ps1.in > "$out/install.ps1"
if [[ ${3:-} == --installers-only ]]; then
    (cd "$out" && sha256sum install.sh install.ps1)
    exit
fi
cp site.css site.js 404.html _headers nodely.svg manifest.webmanifest "$out/"
cp -r fonts icons "$out/"

# The app (Governance, Validator, Attest): its contract interface comes from the verified release above.
export NUP_NETWORK=$NETWORK NUP_NETWORK_LABEL=$NETWORK_LABEL NUP_APP_ID=$APP_ID NUP_CREATOR=$CREATOR NUP_SITE=$SITE \
    NUP_ALGOD=$ALGOD NUP_INDEXER=$INDEXER NUP_REGISTRY=$DELEGATION_REGISTRY NUP_RETI=$RETI_REGISTRY NUP_MIRROR=$MIRROR \
    NUP_UPDATER_VERSION=$version NUP_APP_OUT=$abs_out/app
(cd app && bun install --frozen-lockfile --silent && bun scripts/contract-inputs.ts "$src" >/dev/null &&
    node_modules/.bin/vite build --logLevel warn)
# The chunk manifest stays out of the served files; tests/site.sh reads it for the bundle budget.
mkdir -p app/.build && mv "$NUP_APP_OUT/.vite/manifest.json" "app/.build/$name-manifest.json" && rm -rf "$NUP_APP_OUT/.vite"
app_entry=$(bun -e 'const m = await Bun.file(process.argv[1]).json(); console.log(m["src/boot.ts"].file)' "app/.build/$name-manifest.json")
app_head="<script type=\"module\" src=\"/app/$app_entry\"></script>"
shopt -s nullglob
for m in m/*.json; do
    name=$(basename "$m" .json)
    [[ $(sha256sum "$m" | cut -d' ' -f1) == "$name" ]] || { echo "$m is not named by its sha256" >&2; exit 1; }
    cp "$m" "$out/m/"
done
# The page's ticker shows the digests of the scripts and manifests it serves, repeated to fill a wide screen.
ticker=$(cd "$out" && find . -type f \( -name 'install*' -o -path './m/*' \) -printf '%P\n' | LC_ALL=C sort | xargs sha256sum |
    awk '{printf "<span><b>%s</b>%s</span>", $2, $1}')
ticker=$ticker$ticker
fill index.html.in | awk -v t="$ticker" -v h="$app_head" '{gsub(/@TICKER@/, t); gsub(/@APP_HEAD@/, h); print}' > "$out/index.html"
python3 bootstrap/render.py "$NETWORK" "${INSTALLER_APP_ID:-}" "$SITE" "$out/index.html"
if grep -l '@[A-Z_]*@' "$out/index.html" "$out/install.sh" "$out/install.ps1"; then echo 'unfilled placeholder' >&2; exit 1; fi
# The service worker precaches the finished shell; the local copy inlines the finished page.
(cd app && bun scripts/sw.ts "$abs_out" >/dev/null && bun scripts/local.ts "$abs_out" >/dev/null)
sums=$(cd "$out" && find . -type f ! -name _headers -printf '%P\n' | LC_ALL=C sort | xargs sha256sum)
printf '%s\n' "$sums" > "$out/SHA256SUMS"
echo "built $name site with NodeUp $tag in $out"
