#!/bin/bash
# Run from a trusted checkout. Both tags must be signed by the pinned release key.
set -euo pipefail
export LC_ALL=C GIT_NO_REPLACE_OBJECTS=1
[[ $# == 4 ]] || { echo "usage: $0 NETWORK SITE_TAG UPDATER_REPO UPDATER_TAG" >&2; exit 2; }
network=$1 site_tag=$2 updater=$(realpath "$3") tag=$4
[[ $network =~ ^[a-z][a-z0-9-]*$ && $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GNUPGHOME=$work
fingerprint=B13C12D9898E128C1136B022931AB1B112491E63
gpg --no-options --batch --no-autostart --quiet --import keys/updater-release.asc
verify() {
    local repo=$1 name=$2 oid
    git check-ref-format "refs/tags/$name" || return 1
    oid=$(git -C "$repo" rev-parse --verify "refs/tags/$name^{tag}") || return 1
    # Check the embedded name as well as the signature. Archive by object ID to avoid ref races.
    [[ $(git -C "$repo" cat-file tag "$oid" | sed -n '2,3p') == "$(printf 'type commit\ntag %s' "$name")" ]] || return 1
    git -C "$repo" -c gpg.format=openpgp -c gpg.openpgp.program=gpg verify-tag --raw "$oid" 2>&1 |
        awk -v f="$fingerprint" '$2=="VALIDSIG" && $NF==f { ok=1 } END { exit !ok }' ||
        { echo "untrusted $name signature" >&2; exit 1; }
    printf '%s\n' "$oid"
}
site_oid=$(verify . "$site_tag") || exit 1
node_oid=$(verify "$updater" "$tag") || exit 1
# Use the release workstation's archive settings even on checkouts with CRLF conversion.
archive() {
    local repo=$1
    shift
    git -C "$repo" -c core.autocrlf=false -c tar.umask=0002 archive "$@"
}
mkdir "$work/site"
archive . --format=tar "$site_oid" | tar -xf - -C "$work/site"
cache=$work/site/.cache/$tag
mkdir -p "$cache"
version=${tag#v}
grep -Fxq "UPDATER_VERSION=$version" "$work/site/networks/$network.env" || { echo 'tag does not match network pin' >&2; exit 1; }
archive "$updater" --prefix="nodely-updater-$version/" --format=tar.gz "$node_oid" > "$cache/nodely-updater-$version.tar.gz"
# The build verifies the detached signature against the locally reconstructed archive.
for f in SHA256SUMS SHA256SUMS.asc; do
    if [[ -s .cache/$tag/$f ]]; then cp ".cache/$tag/$f" "$cache/"
    else curl -qfsSL --proto '=https' -o "$cache/$f" "https://github.com/AlgoNode/nodely-updater/releases/download/$tag/$f"; fi
done
"$work/site/build.sh" "$network" "$work/out" --installers-only
