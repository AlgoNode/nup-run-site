#!/bin/bash
# Rebuild from two disposable signed tags. No user key or network access.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
export GNUPGHOME=$work/home GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
mkdir -m 700 "$GNUPGHOME"
trap 'gpgconf --kill gpg-agent; rm -rf "$work"' EXIT
gpg --batch --passphrase '' --quick-generate-key fixture@example.invalid ed25519 sign 0
key=$(gpg --batch --with-colons --list-keys | awk -F: '$1=="fpr" {print $10; exit}')
for repo in node site; do
    git init -q "$work/$repo"
    git -C "$work/$repo" config user.name Fixture
    git -C "$work/$repo" config user.email fixture@example.invalid
    git -C "$work/$repo" config user.signingkey "$key"
done
cp -r build.sh verify-installers.sh install.sh.in install.ps1.in networks keys "$work/site/"
cd "$work"
gpg --armor --export "$key" > site/keys/updater-release.asc
sed -i "s/B13C12D9898E128C1136B022931AB1B112491E63/$key/g" site/{build,verify-installers}.sh
sed -i 's/^UPDATER_VERSION=.*/UPDATER_VERSION=9.9.9/' site/networks/testnet.env
mkdir node/lib
echo 9.9.9 > node/lib/VERSION
echo '--archive-sha256)' > node/install-linux.sh
cp node/install-linux.sh node/install-macos.sh
# shellcheck disable=SC2016
echo '[string]$ArchiveSha256' > node/install-windows.ps1
for repo in node site; do
    git -C "$repo" add .
    git -C "$repo" commit -qm fixture
    git -C "$repo" tag -s v9.9.9 -m fixture
done
mkdir -p site/.cache/v9.9.9
git -C node archive --format=tar.gz --prefix=nodely-updater-9.9.9/ v9.9.9 > site/.cache/v9.9.9/nodely-updater-9.9.9.tar.gz
(cd site/.cache/v9.9.9 && sha256sum -- *.tar.gz > SHA256SUMS && gpg --batch -a -b SHA256SUMS)
cd site
./build.sh testnet "$work/out" --installers-only > "$work/expected"
echo 'dirty checkout must be ignored' >> install.sh.in
./verify-installers.sh testnet v9.9.9 ../node v9.9.9 > "$work/actual"
cmp "$work/expected" "$work/actual"
git tag -a unsigned -m unsigned
git update-ref refs/tags/alias "$(git rev-parse v9.9.9)"
for bad in unsigned alias; do
    if ./verify-installers.sh testnet "$bad" ../node v9.9.9; then echo "accepted $bad" >&2; exit 1; fi
done
echo 'PASS signed-tag reproduction, dirty checkout, unsigned and renamed tag refusals'
