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
[[ $(wc -l < "$work/expected") == 2 ]]
(cd "$work/out" && sha256sum install.sh install.ps1) | cmp "$work/expected" -
echo 'dirty checkout must be ignored' >> install.sh.in
echo 'dirty checkout must be ignored' >> ../node/install-linux.sh
# An admin's Git defaults must not change either archive.
for repo in . ../node; do
    git -C "$repo" config core.autocrlf true
    git -C "$repo" config tar.umask 0077
done
./verify-installers.sh testnet v9.9.9 ../node v9.9.9 > "$work/actual"
cmp "$work/expected" "$work/actual"
reject() {
    if ./verify-installers.sh testnet "$1" ../node "$2" > "$work/actual" 2>"$work/error"; then
        echo "accepted $1 / $2" >&2; exit 1
    fi
    [[ ! -s $work/actual ]] || { echo 'printed hashes on failure' >&2; exit 1; }
    if [[ -n ${3:-} ]]; then grep -Fq "$3" "$work/error" || { cat "$work/error" >&2; exit 1; }; fi
}
git tag -a unsigned -m unsigned
git update-ref refs/tags/alias "$(git rev-parse v9.9.9)"
reject unsigned v9.9.9 'untrusted unsigned signature'
reject alias v9.9.9
git -C ../node tag -a v9.9.8 -m unsigned
reject v9.9.9 v9.9.8 'untrusted v9.9.8 signature'
git -C ../node tag -s v9.9.7 -m mismatched
reject v9.9.9 v9.9.7 'tag does not match network pin'
echo tampered >> .cache/v9.9.9/SHA256SUMS
reject v9.9.9 v9.9.9 'lacks a good release-key signature'
echo 'PASS signed tags, reproducible hashes, dirty checkouts, tag refusals and tampered checksums'
