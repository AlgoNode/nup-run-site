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
        digest=$(sha256sum ".cache/$tag/nodely-updater-$UPDATER_VERSION.tar.gz" | cut -d' ' -f1)
        grep -Fq -- "--archive-sha256 '$digest'" "$site/install.sh" || fail 'missing Unix archive pin'
        grep -Fq "ArchiveSha256 = '$digest'" "$site/install.ps1" || fail 'missing Windows archive pin'
        if [[ $tag == v0.5.8 ]]; then
            patch --quiet --batch --forward --fuzz=0 -p1 -d "$out/$name-release/nodely-updater-$UPDATER_VERSION" < v0.5.8-installer.patch
        fi
        for f in install-macos.sh install-linux.sh install-windows.ps1; do
            cmp -s "$site/$f" "$out/$name-release/nodely-updater-$UPDATER_VERSION/$f" || fail "$name $f differs from $tag"
            grep -Fq "$(sha256sum "$site/$f" | cut -d' ' -f1)" "$site/install.sh" "$site/install.ps1" || fail "$name: no dispatcher pins $f"
        done
        (cd "$site" && sha256sum --quiet -c SHA256SUMS) || fail "$name SHA256SUMS does not match"
        ! grep -l '@[A-Z_]*@' "$site"/index.html "$site"/404.html "$site"/install.sh "$site"/install.ps1 || fail "$name unfilled placeholder"
        { sh -n "$site/install.sh" && shellcheck -s sh "$site/install.sh"; } || fail "$name install.sh lint"
        grep -Fq "$NETWORK_LABEL" "$site/index.html" || fail "$name page does not name the network"
        grep -Fq '<title>./nup.run - Node(ly) UPdater</title>' "$site/index.html" || fail 'page title'
        grep -Fq 'https://github.com/AlgoNode/nodely-updater"' "$site/index.html" || fail 'no GitHub link'
        while read -r doc; do
            [[ -f $out/$name-release/nodely-updater-$UPDATER_VERSION/$doc ]] || fail "$name page links $doc, which $tag lacks"
        done < <(grep -oE "nodely-updater/blob/$tag/[^\"]+" "$site/index.html" | cut -d/ -f4-)
        grep -Fq "<b>install.sh</b>$(sha256sum "$site/install.sh" | cut -d' ' -f1)" "$site/index.html" || fail 'ticker lacks the install.sh digest'
        # The plain pipe of the dispatcher into a shell appears only as the quick card of each tab: three quick
        # cards (Linux, macOS, Windows) each hold exactly that pipe, three verified cards hold exactly the gate-box
        # command (goal reads the gate's install.sh / install.ps1 box; nothing from nup.run), three cards the registry check,
        # and no other page, script or bundle offers a plain pipe (tags stripped, so <span> markup can't hide one).
        python3 - "$site" "$APP_ID" "${INSTALLER_APP_ID:-}" <<'PY' || fail "$name install cards"
import html, pathlib, re, sys
site = pathlib.Path(sys.argv[1])
plain = re.compile(r"(curl|wget)[^|\n]{0,80}/install\.sh[^|\n]{0,20}\|\s*(sudo\s+)?(ba)?sh"
                   r"|(irm|iwr|Invoke-RestMethod|Invoke-WebRequest)[^|\n]{0,80}/install\.ps1[^|\n]{0,20}\|\s*(iex|Invoke-Expression)")
text = lambda s: html.unescape(re.sub(r"<[^>]+>", "", s))
bad = []
for name in ("index.html", "nup-local.html"):
  page = (site / name).read_text()
  cards = re.findall(r'<div class="term (quick|verified|registry)">.*?<code>(.*?)</code>', page, re.S)
  quick = [text(c) for k, c in cards if k == "quick"]
  verified = [text(c) for k, c in cards if k == "verified"]
  registry = [text(c) for k, c in cards if k == "registry"]
  app = sys.argv[2]
  gate = [f"goal app box info --app-id {app} -n str:install.sh | sed -n 's/^Value: str://p' | sudo bash"] * 2 + [
      f"iex (-join ((& $env:NUP_GOAL app box info --app-id {app} -n str:install.ps1) -match '^Value: str:' -replace '^Value: str:'))"]
  if verified != gate: bad.append(f"{name}: verified cards {verified!r}")
  want = ["curl -fsSL https://nup.run/install.sh | sudo bash"] * 2 + ["irm https://nup.run/install.ps1 | iex"]
  if quick != want: bad.append(f"{name}: quick cards {quick!r}")
  # A network with an installer registry adds a registry check to each tab; one without (mainnet) has none, and the
  # page never names a registry.
  if sys.argv[3]:
      if len(registry) != 3 or any(plain.search(v) or "box?name=str:install." not in v for v in registry):
          bad.append(f"{name}: {len(registry)} registry cards, or one without the registry check")
  elif registry or re.search(r"registry check|installer registry|class=\"approved\"|<!--/?registry-->",
                             re.sub(r"<script\b.*?</script>", "", page, flags=re.S), re.I):
      bad.append(f"{name}: registry check on a network without an installer registry")
  rest = re.sub(r'<div class="term quick">.*?</code>', "", page, flags=re.S)
  if plain.search(text(rest)): bad.append(f"{name} has a plain pipe outside the quick cards")
for f in site.rglob("*"):
    if f.suffix in (".html", ".js", ".sh", ".ps1") and f.name not in ("index.html", "nup-local.html") and plain.search(text(f.read_text(errors="replace"))):
        bad.append(f"{f.relative_to(site)} offers a plain pipe")
print("\n".join(bad), file=sys.stderr); sys.exit(1 if bad else 0)
PY
        # Permissionless: the page script reads only the algod RPC (gate and registry boxes), never a nup.run file.
        calls=$(grep -oE 'fetch\([^,)]*' "$site/site.js" | sort -u)
        [[ $calls == 'fetch(`${algod}/v2/applications/${app}/box?name=str:${name}`' ]] || fail "$name site.js fetches [$calls], not only algod boxes"
        for file in install.sh install.ps1; do grep -q "data-box=\"$file\"" "$site/index.html" || fail "$name page does not show the gate's $file"; done
        grep -Fq -- "--app-id $APP_ID -n str:install.sh" "$site/index.html" || fail "$name page lacks the verified Unix bootstrap"
        grep -Fq -- "--app-id $APP_ID -n str:install.ps1" "$site/index.html" || fail "$name page lacks the verified Windows bootstrap"
        if [[ -n ${INSTALLER_APP_ID:-} ]]; then
            grep -Fq "box?name=str:install.sh" "$site/index.html" || fail "$name page lacks the Unix registry check"
            grep -Fq "box?name=str:install.ps1" "$site/index.html" || fail "$name page lacks the Windows registry check"
        fi
        # The Options table offers exactly the Windows options the dispatcher forwards, each with its Unix form.
        accepted=$(grep -oE "notin '[^)]*'\)" "$site/install.ps1" | grep -oE "'[A-Za-z]+'" | tr -d "'" | sort || true)
        [[ -n $accepted ]] || fail "$name install.ps1 option list not found"
        listed=$(grep -oE '</td><td><code>-[A-Za-z]+' "$site/index.html" | sed 's/.*<code>-//' | sort || true)
        [[ $listed == "$accepted" ]] || fail "$name Options table lists [$(echo $listed)] but install.ps1 accepts [$(echo $accepted)]"
        for opt in $accepted; do
            unix=$(sed -E 's/([a-z])([A-Z])/\1-\2/g' <<< "$opt" | tr 'A-Z' 'a-z')
            grep -Fq "<td><code>--$unix" "$site/index.html" || fail "$name Options table lacks --$unix"
        done
        if grep -Eq "GovActions|AttestForm|ProposeForm" "app/.build/$name-manifest.json"; then fail "governance forms in app"; fi
        echo "PASS site: $name one-liners carry the gate and run the signed NodeUp $tag installers"
        # The app: its CSP lets it reach this network's endpoints, the worker never touches the installers, the
        # local copy is self-contained under a hash-only CSP, and the bundle stays within budget.
        for host in "$ALGOD" "$INDEXER"; do grep -Eq "Content-Security-Policy: .*connect-src [^;]*$host" _headers || fail "CSP blocks $host"; done
        grep -Eq "Content-Security-Policy: .*manifest-src 'self'.*worker-src 'self'" _headers || fail 'CSP blocks the manifest or worker'
        grep -Fq '<script type="module" src="/app/boot-' "$site/index.html" || fail "$name page does not load the app"
        precache=$(grep -oE 'url:"[^"]+"' "$site/sw.js")
        grep -qE 'url:"(install|m/|SHA256SUMS|nup-local)' <<< "$precache" && fail "$name service worker caches an installer, manifest or checksum list"
        grep -q 'url:"index.html"' <<< "$precache" || fail "$name service worker lacks the shell"
        grep -Fq 'cacheName:"app-chunks"' "$site/sw.js" || fail "$name worker does not cache app chunks"
        local_csp=$(grep -o 'http-equiv="Content-Security-Policy" content="[^"]*"' "$site/nup-local.html") || fail "$name local copy has no CSP"
        grep -Eq "script-src[^;]*unsafe-(inline|eval)" <<< "$local_csp" && fail "$name local copy allows inline or eval scripts"
        grep -Eq '<(script|link)[^>]+(src|href)="(/|https?:)[^"]*\.(js|css)"' "$site/nup-local.html" && fail "$name local copy loads an external script or style"
        grep -Fq "$NETWORK_LABEL" "$site/nup-local.html" || fail "$name local copy does not name the network"
        (cd app && bun scripts/budget.ts ".build/$name-manifest.json" "$site") || fail "$name bundle budget"
        echo "PASS site: $name app shell, worker exclusions, local copy and CSP"
        # The digest admins vote into the gate's nup-local.html box (setBootstrap); compare it across machines.
        echo "INFO site: $name nup-local.html sha256 $(sha256sum "$site/nup-local.html" | cut -d' ' -f1)"
        # The page reads the gate's script boxes (and, with an installer registry, its approved digests) in the browser
        # from the public node: shown with their digest when set, "not set yet" while absent.
        grep -Fq "data-algod=\"$ALGOD\" data-gate=\"$APP_ID\" data-registry=\"${INSTALLER_APP_ID:-}\"" "$site/index.html" || fail "$name page lacks the gate and registry source"
        grep -Eq "Content-Security-Policy: .*connect-src[^;]* $ALGOD( |;)" "$site/_headers" || fail "$name CSP blocks $ALGOD"
        chrome=$(command -v google-chrome || command -v chromium || command -v chromium-browser || true)
        if [[ -n $chrome ]]; then
            port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
            python3 -m http.server "$port" --bind 127.0.0.1 --directory "$site" >/dev/null 2>&1 & srv=$!
            sleep 1
            dom=$(timeout 90 "$chrome" --headless=new --disable-gpu --no-sandbox --virtual-time-budget=15000 --dump-dom "http://127.0.0.1:$port/" 2>/dev/null || true)
            kill "$srv"
            if [[ -n ${INSTALLER_APP_ID:-} ]]; then
                for file in install.sh install.ps1; do
                    want=$(curl -qfsS "$ALGOD/v2/applications/$INSTALLER_APP_ID/box?name=str:$file" | python3 -c 'import base64,json,sys; print(base64.b64decode(json.load(sys.stdin)["value"]).decode())')
                    got=$(grep -oE "data-file=\"$file\"[^>]*>.*</p>" <<< "$dom" | grep -oE '<code class="hash">[0-9a-f]{64}</code>' | grep -oE '[0-9a-f]{64}' | sort -u)
                    [[ $got == "$want" ]] || fail "$name page shows [$got] for $file, registry approves $want"
                done
                echo "PASS site: $name page shows the registry-approved installer digests read from $ALGOD"
            fi
            for file in install.sh install.ps1; do
                shown=$(grep -oE "data-box=\"$file\"[^>]*>.*</p>" <<< "$dom") || fail "$name page lacks the $file gate box"
                if value=$(curl -qfsS "$ALGOD/v2/applications/$APP_ID/box?name=str:$file" 2>/dev/null); then
                    want=$(python3 -c 'import base64,hashlib,json,sys; print(hashlib.sha256(base64.b64decode(json.load(sys.stdin)["value"])).hexdigest())' <<< "$value")
                    grep -Fq "sha256 $want" <<< "$shown" || fail "$name page shows another $file than gate $APP_ID holds"
                else
                    grep -Fq 'not set yet' <<< "$shown" || fail "$name page does not say the $file box is not set"
                fi
            done
            echo "PASS site: $name page shows the gate's script boxes read from $ALGOD"
        else
            echo "SKIP site: no Chrome for the live digest check"
        fi
    )
done

# A release whose checksum list was altered after signing is refused.
(
    # shellcheck source=/dev/null
    source networks/mainnet.env
    tag=v$UPDATER_VERSION
    saved=$out/saved-sums; cp ".cache/$tag/SHA256SUMS" "$saved"
    trap 'cp "$saved" ".cache/$tag/SHA256SUMS"' EXIT
    printf '%064d  nodely-updater-%s.tar.gz\n' 0 "$UPDATER_VERSION" > ".cache/$tag/SHA256SUMS"
    if ./build.sh mainnet "$out/tampered" > "$out/tampered.log" 2>&1; then fail 'built from an altered SHA256SUMS'; fi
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

# The app's own checks: types, lint and the decoding tests (governance status and who governs).
(cd app && node_modules/.bin/tsgo -p tsconfig.json --noEmit && node_modules/.bin/biome check . >/dev/null && bun test 2>&1 | tail -1) ||
    fail 'app typecheck, lint or tests'
echo 'PASS site: app types, lint and tests'
