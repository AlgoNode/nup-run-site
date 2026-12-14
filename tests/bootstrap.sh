#!/bin/bash
# Test the copy commands themselves, as the page shows them. The mock sudo only records the options it gets.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export work PATH=$work:$PATH
unset NUP_CONTAINER NUP_REST
cp index.html.in "$work/page"
python3 bootstrap/render.py testnet 1234 https://nup.run "$work/page"
# The copy buttons copy the text of the page's <pre><code> blocks: Linux, macOS, Windows.
python3 - <<'PY'
import html, os, pathlib, re
work = pathlib.Path(os.environ['work'])
blocks = [html.unescape(b) for b in re.findall(r'<pre><code>(.*?)</code></pre>', (work / 'page').read_text(), re.S)]
assert len(blocks) == 3 and blocks[0] == blocks[1], 'expected the Unix command twice and the Windows command once'
for ext, text, cont, last in (('sh', blocks[0], ' \\', "' nodeup"), ('ps1', blocks[2], ' `', '}')):
    lines = text.split('\n')
    # What the operator asked for: one command, visibly split over lines that end in a continuation character.
    assert len(lines) >= 10, ext + ' command is not laid out over several lines'
    assert all(line.endswith(cont) for line in lines[:-1]), ext + ' line lacks its continuation character'
    assert lines[-1] == last, ext + ' command does not end in ' + last
    assert not [line for line in lines if line != line.rstrip() or '\t' in line or '\r' in line], ext + ' trailing whitespace, tab or CR'
    (work / ('run.' + ext)).write_text(text + '\n')
PY
# Windows PowerShell 5.1 prints "Writing web request" progress for every download unless progress is off.
[[ $(sed -n 2,3p "$work/run.ps1") == "  \$ErrorActionPreference='Stop'; \`"$'\n'"  \$ProgressPreference='SilentlyContinue'; \`" ]] ||
    { echo 'ps1 command shows download progress' >&2; exit 1; }
cat > "$work/goal" <<'STUB'
#!/bin/bash
case $1 in
    node) echo "Genesis hash: ${NETWORK_HASH:-SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=}"
          echo "Time since last block: ${AGE:-0.1}s"
          echo "Sync Time: ${SYNC:-0.0}s";;
    app) [[ $5 == 1234 && $7 == str:install.* ]] || exit 1
         echo "Name:  $7"
         echo "Value: str:$PIN"
         # goal starts a kmd for the data directory on demand, as on Windows.
         if [[ -n ${ALGORAND_DATA:-} ]]; then
             pidfile=$ALGORAND_DATA/kmd-v0.5/kmd.pid
             if ! { [[ -s $pidfile ]] && kill -0 "$(cat "$pidfile")" 2>/dev/null; }; then
                 mkdir -p "${pidfile%/*}"
                 "$work/kmd" 600 </dev/null >/dev/null 2>&1 &
                 echo $! > "$pidfile"
             fi
         fi;;
    kmd) [[ $2 == stop ]] || exit 1
         kill "$(cat "$ALGORAND_DATA/kmd-v0.5/kmd.pid")"; rm "$ALGORAND_DATA/kmd-v0.5/kmd.pid"
         echo stop >> "$work/kmdstop";;
esac
STUB
cp "$(command -v sleep)" "$work/kmd"
cat > "$work/sudo" <<'STUB'
#!/bin/bash
# sudo bash SCRIPT [OPTION...]: record the options the installer would get.
echo "ran${3:+ ${*:3}}" >> "$work/ran"
STUB
cat > "$work/curl" <<'STUB'
#!/bin/bash
set -eu
url=${*: -1}
case $url in
    https://testnet-api.algonode.cloud/*) fault=;;
    https://testnet-api.4160.nodely.dev/*) fault=${FAULT:-};;
    *) cp "$work/file" "$url"; exit;;
esac
case $url in
    */transactions/params)
        hash='SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI='
        if [[ $fault == network ]]; then hash=wrong; fi
        printf '{"genesis-hash":"%s"}\n' "$hash";;
    */status)
        round=123 sync=0
        if [[ $fault == sync ]]; then sync=1; fi
        if [[ $fault == round ]]; then round=0; fi
        printf '{"last-round":%s,"catchup-time":%s}\n' "$round" "$sync";;
    */blocks/*)
        ts=$(date +%s)
        if [[ $fault == stale ]]; then ts=$((ts-120)); fi
        printf '{"block":{"ts":%s}}\n' "$ts";;
    */applications/1234/box?name=str:install.*)
        if [[ $fault == disagree ]]; then PIN=$(printf '%064d' 0); fi
        printf '{"value":"%s"}\n' "$(printf %s "$PIN" | base64 -w0)"
        if [[ $fault == transport ]]; then exit 18; fi;;
    *) exit 1;;
esac
STUB
cat > "$work/docker" <<'STUB'
#!/bin/bash
[[ $1 == exec && $2 == nodekit && $3 == goal ]] || exit 1
echo "$4" >> "$work/container"
exec goal "${@:4}"
STUB
chmod +x "$work/"{goal,curl,sudo,docker}
export NUP_GOAL=$work/goal
printf '\n' > "$work/file"
# Pasted into the user's login shell (bash, dash as sh, zsh), as one argument or line by line on stdin, the text is one
# command, bash -c SCRIPT nodeup, and an option typed after its last line reaches the installer.
shells=(bash dash zsh)
if ! command -v zsh >/dev/null; then
    [[ -z ${CI:-} ]] || { echo 'zsh is missing in CI' >&2; exit 1; }
    echo 'SKIP sh pasted into zsh: zsh is not installed'; shells=(bash dash)
fi
PIN=$(sha256sum "$work/file" | cut -d' ' -f1) text="$(<"$work/run.sh") --plan"; export PIN
for sh in "${shells[@]}"; do
    # shellcheck disable=SC2016
    words=$("$sh" -c 'eval "set -- $1"; echo "$# $1 $2 $4 $5"' _ "$text")
    [[ $words == '5 bash -c nodeup --plan' ]] || { echo "$sh reads the sh command as: $words" >&2; exit 1; }
    : > "$work/ran"
    "$sh" -c "$text"
    printf '%s\n' "$text" | "$sh" -s
    [[ $(cat "$work/ran") == 'ran --plan'$'\n''ran --plan' ]] || { echo "$sh did not run the pasted sh command once with --plan" >&2; exit 1; }
done
echo "PASS sh pasted into ${shells[*]}: one command over $(wc -l < "$work/run.sh") lines, --plan reaches the installer"
if command -v pwsh >/dev/null; then
    cat > "$work/mock.ps1" <<'PS'
function Invoke-WebRequest([switch]$UseBasicParsing,[string]$Uri,[string]$OutFile) {
    Copy-Item -LiteralPath "$env:work/file" -Destination $OutFile
}
function Invoke-RestMethod([string]$Uri) {
    $result=& "$env:work/curl" $Uri
    if ($LASTEXITCODE) { throw 'request failed' }
    $result | ConvertFrom-Json
}
PS
    cat "$work/run.ps1" >> "$work/mock.ps1"
fi
for ext in sh ps1; do
    cmd=(bash "$work/run.sh")
    if [[ $ext == ps1 ]]; then
        command -v pwsh >/dev/null || continue
        cmd=(pwsh -NoProfile -File "$work/mock.ps1")
        # shellcheck disable=SC2016
        echo 'Add-Content "$env:work/ran" ran' > "$work/file"
    fi
    PIN=$(sha256sum "$work/file" | cut -d' ' -f1); export PIN
    : > "$work/ran"
    for failure in NETWORK_HASH=wrong AGE=100 SYNC=2 PIN=bad PIN="$(printf '%064d' 0)"; do
        if env "$failure" "${cmd[@]}" >/dev/null 2>&1; then echo "accepted $failure" >&2; exit 1; fi
    done
    [[ ! -s $work/ran ]]
    "${cmd[@]}"
    [[ $(cat "$work/ran") == ran ]]
    if [[ $ext == sh ]]; then
        NUP_CONTAINER=nodekit "${cmd[@]}"
        [[ $(cat "$work/container") == $'node\napp' ]]
    fi
    : > "$work/ran"
    for fault in network stale sync round disagree transport; do
        if NUP_REST=1 FAULT=$fault "${cmd[@]}" >/dev/null 2>&1; then echo "$ext accepted $fault" >&2; exit 1; fi
    done
    [[ ! -s $work/ran ]]
    NUP_REST=1 "${cmd[@]}"
    [[ $(cat "$work/ran") == ran ]]
    if [[ $ext == ps1 ]]; then
        # A kmd that the check's goal call starts is stopped before the installer runs; an operator's kmd stays.
        data=$work/data; pidfile=$data/kmd-v0.5/kmd.pid
        : > "$work/kmdstop"
        ALGORAND_DATA=$data "${cmd[@]}"
        [[ $(cat "$work/kmdstop") == stop && ! -e $pidfile ]] || { echo 'ps1 left the kmd it started running' >&2; exit 1; }
        mkdir -p "${pidfile%/*}"; "$work/kmd" 600 </dev/null >/dev/null 2>&1 & operator=$!; echo $operator > "$pidfile"
        : > "$work/kmdstop"
        ALGORAND_DATA=$data "${cmd[@]}"
        [[ ! -s $work/kmdstop ]] && kill -0 "$operator" || { echo "ps1 stopped the operator's kmd" >&2; exit 1; }
        kill "$operator"; rm -f "$pidfile"
    fi
    echo "PASS $ext local and two-provider checks, freshness, sync, network and digest"
done
if command -v pwsh >/dev/null; then
    pwsh -NoProfile -File tests/bootstrap.ps1 "$work/page"
else
    echo 'SKIP ps1 console checks: pwsh is not installed (CI runs them with pwsh and Windows PowerShell 5.1)'
fi
