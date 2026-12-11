#!/bin/bash
# Build every network's site and check what its one-liners will run.
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "FAIL site: $*" >&2; exit 1; }
out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
for env in networks/*.env; do
    name=$(basename "$env" .env)
    ./build.sh "$name" "$out/$name" >/dev/null
    site=$out/$name
    (
        # shellcheck source=/dev/null
        source "$env"
        tag=v$UPDATER_VERSION base="https://github.com/AlgoNode/nodely-updater/releases/download/$tag"
        grep -Fq -- "--app-id '$APP_ID' --creator '$CREATOR' --mirror '$MIRROR'" "$site/install.sh" || fail "$name install.sh lacks the gate"
        grep -Fq "AppId = '$APP_ID'; Creator = '$CREATOR'; Mirror = '$MIRROR'" "$site/install.ps1" || fail "$name install.ps1 lacks the gate"
        grep -Fq -- "--version '$UPDATER_VERSION' --release-base '$base'" "$site/install.sh" || fail "$name install.sh is not pinned to $tag"
        grep -Fq "Version = '$UPDATER_VERSION'; ReleaseBase = '$base'" "$site/install.ps1" || fail "$name install.ps1 is not pinned to $tag"
        mkdir "$out/$name-release"
        tar -xzf ".cache/$tag/nodely-updater-$UPDATER_VERSION.tar.gz" -C "$out/$name-release"
        for f in install-macos.sh install-linux.sh install-windows.ps1; do
            cmp -s "$site/$f" "$out/$name-release/nodely-updater-$UPDATER_VERSION/$f" || fail "$name $f differs from $tag"
            grep -Fq "$(sha256sum "$site/$f" | cut -d' ' -f1)" "$site/install.sh" "$site/install.ps1" || fail "$name: no dispatcher pins $f"
        done
        (cd "$site" && sha256sum --quiet -c SHA256SUMS) || fail "$name SHA256SUMS does not match"
        ! grep -l '@[A-Z_]*@' "$site"/*.html "$site"/install.sh "$site"/install.ps1 || fail "$name unfilled placeholder"
        { sh -n "$site/install.sh" && shellcheck -s sh "$site/install.sh"; } || fail "$name install.sh lint"
        grep -Fq "$NETWORK_LABEL" "$site/index.html" || fail "$name page does not name the network"
        grep -Fq '<title>./nup.run - Node(ly) UPdater</title>' "$site/index.html" || fail 'page title'
        grep -Fq 'https://github.com/AlgoNode/nodely-updater"' "$site/index.html" || fail 'no GitHub link'
        while read -r doc; do
            [[ -f $out/$name-release/nodely-updater-$UPDATER_VERSION/$doc ]] || fail "$name page links $doc, which $tag lacks"
        done < <(grep -oE "nodely-updater/blob/$tag/[^\"]+" "$site/index.html" | cut -d/ -f4-)
        grep -Fq "<b>install.sh</b>$(sha256sum "$site/install.sh" | cut -d' ' -f1)" "$site/index.html" || fail 'ticker lacks the install.sh digest'
        echo "PASS site: $name one-liners carry the gate and run the signed NodeUp $tag installers"
    )
done

# A release whose checksum list was altered after signing is refused.
(
    # shellcheck source=/dev/null
    source networks/testnet.env
    tag=v$UPDATER_VERSION
    saved=$out/saved-sums; cp ".cache/$tag/SHA256SUMS" "$saved"
    trap 'cp "$saved" ".cache/$tag/SHA256SUMS"' EXIT
    printf '%064d  nodely-updater-%s.tar.gz\n' 0 "$UPDATER_VERSION" > ".cache/$tag/SHA256SUMS"
    if ./build.sh testnet "$out/tampered" > "$out/tampered.log" 2>&1; then fail 'built from an altered SHA256SUMS'; fi
    grep -Fq 'lacks a good release-key signature' "$out/tampered.log" || fail 'altered SHA256SUMS refused for another reason'
)
echo 'PASS site: an altered release checksum list is refused'

# Type guard: every size and family in the stylesheet comes from the named scale (--text-*, --font-*).
css=site.css
if grep -n -E 'font-size:' "$css" | grep -v -E 'font-size: var\(--text-[a-z-]+\)'; then fail 'raw font-size in site.css'; fi
if grep -n -E 'font-family:' "$css" | grep -v -E '@font-face|font-family: var\(--font-(sans|mono)\)'; then fail 'raw font-family in site.css'; fi
if grep -n -E '(^|[;{ ])font:' "$css" | grep -v -E 'font: inherit'; then fail 'font shorthand in site.css'; fi
grep -Eq "Content-Security-Policy: .*font-src 'self'" _headers || fail 'CSP blocks the self-hosted fonts'
echo 'PASS site: stylesheet uses the named type scale and the CSP allows its fonts'
