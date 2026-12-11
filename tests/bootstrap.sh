#!/bin/bash
# Test the copy commands themselves. The mock sudo only records invocation.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export work PATH=$work:$PATH
printf '@CHECK_SH@\n@CHECK_PS1@\n' > "$work/page"
python3 bootstrap/render.py testnet 1234 https://nup.run "$work/page"
python3 - <<'PY'
import html, os, pathlib
work=pathlib.Path(os.environ['work'])
for ext,line in zip(('sh','ps1'),(work/'page').read_text().splitlines(),strict=True):
    (work/('run.'+ext)).write_text(html.unescape(line)+'\n')
PY
cat > "$work/goal" <<'STUB'
#!/bin/bash
case $1 in
    node) echo "Genesis hash: ${NETWORK_HASH:-SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=}"
          echo "Time since last block: ${AGE:-0.1}s"
          echo "Sync Time: ${SYNC:-0.0}s";;
    app) [[ $5 == 1234 && $7 == str:install.* ]] || exit 1
         echo "Name:  $7"
         echo "Value: str:$PIN";;
esac
STUB
cat > "$work/sudo" <<'STUB'
#!/bin/bash
echo ran >> "$work/ran"
STUB
cat > "$work/curl" <<'STUB'
#!/bin/bash
cp "$work/file" "${*: -1}"
STUB
chmod +x "$work/"{goal,curl,sudo}
export NUP_GOAL=$work/goal
printf '\n' > "$work/file"
if command -v pwsh >/dev/null; then
    cat > "$work/mock.ps1" <<'PS'
function Invoke-WebRequest([switch]$UseBasicParsing,[string]$Uri,[string]$OutFile) {
    Copy-Item -LiteralPath "$env:work/file" -Destination $OutFile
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
    for failure in NETWORK_HASH=wrong AGE=100 SYNC=2 PIN=bad; do
        if env "$failure" "${cmd[@]}" >/dev/null 2>&1; then echo "accepted $failure" >&2; exit 1; fi
    done
    [[ ! -s $work/ran ]]
    "${cmd[@]}"
    [[ $(cat "$work/ran") == ran ]]
    echo "PASS $ext registry, stale node, sync, network and digest"
done
