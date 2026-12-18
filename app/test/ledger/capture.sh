#!/usr/bin/env bash
# Recapture test/fixtures/booking from the pinned NodeUp release's private-ledger suite (tests/delegation-registry.sh
# with TEST_UNSIGNED_BOOKING=1): the CLI's unsigned booking-request / set-level file next to every app and box of the
# gate, delegation registry and Réti test registry, dumped just before the suite signs the file.
# Run only against the disposable dev-mode network the suite creates. The updater refuses to run next to another
# algod, and algod refuses root: run it in its own PID namespace as the current user, e.g.
#   TMPDIR=<scratch> unshare --map-current-user -pf --mount-proc bash test/ledger/capture.sh <nodeup repo> [tag]
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
repo=${1:?usage: capture.sh NODEUP_REPO [TAG]} tag=${2:-v0.5.14}
: "${TMPDIR:?set TMPDIR to a scratch directory}"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
git -C "$repo" archive "$tag" | tar -xf - -C "$scratch"
cd "$scratch"
cat > tests/fixture-dump.sh <<'SCRIPT'
fixture_dump() {
    local out=$FIXTURE_OUT/$1 apps='{}' id info boxes n v
    mkdir -p "$out"
    cp "$2" "$out/cli.txn"
    api /v2/transactions/params > "$out/params.json"
    for id in "$gate" "$app" "$reti"; do
        info=$(api "/v2/applications/$id") boxes='{}'
        while read -r n; do
            [[ -n $n ]] || continue
            v=$(api "/v2/applications/$id/box?name=b64:$(printf %s "$n" | jq -sRr @uri)" | jq -r .value)
            boxes=$(jq -c --arg n "$n" --arg v "$v" '.[$n]=$v' <<< "$boxes")
        done < <(api "/v2/applications/$id/boxes" | jq -r '.boxes[]?.name')
        apps=$(jq -c --arg id "$id" --argjson app "$info" --argjson boxes "$boxes" '.[$id]={app:$app,boxes:$boxes}' <<< "$apps")
    done
    jq -n --argjson apps "$apps" '{apps:$apps}' > "$out/state.json"
}
address_of() { xxd -r -p | python3 -c 'import base64,hashlib,sys;r=sys.stdin.buffer.read();print(base64.b32encode(r+hashlib.new("sha512_256",r).digest()[-4:]).decode().rstrip("="))'; }
SCRIPT
python3 - <<'PY'
import pathlib
p = pathlib.Path('tests/unsigned-booking.sh')
s = p.read_text()
s = s.replace('# shellcheck shell=bash\n', '# shellcheck shell=bash\nsource "$root/tests/fixture-dump.sh"\n', 1)
sign = '    if [[ $kind != renewal ]]; then unsigned=${files[-1]}; fi\n    goal clerk sign -i "$unsigned" -o signed\n'
assert sign in s
s = s.replace(sign, sign.replace('    goal clerk sign', '    fixture_dump "$kind" "$unsigned"\n    goal clerk sign'))
level = '    sent=${files[0]}; if [[ $name != set-level && $name != decline ]]; then sent=${files[-1]}; fi\n'
assert level in s
s = s.replace(level, level + '    if [[ $name == set-level ]]; then fixture_dump level "$sent"; fi\n')
reti = 'generate_booking reti '
assert reti in s
env = ('printf \'%s\\n\' "gate=$gate" "registry=$app" "reti=$reti" "owner=$owner" "delegate=$grant_delegate" '
       '"grant=$(printf %s "$granthex" | address_of)" "pool=$pool" "target=$target_hex" "retigrant=$reti_grant" '
       '> "$FIXTURE_OUT/env"\n')
i = s.index(reti)
p.write_text(s[:i] + env + s[i:])
PY
out=$scratch/out
mkdir "$out"
FIXTURE_OUT=$out TEST_UNSIGNED_BOOKING=1 bash tests/delegation-registry.sh
dest=$here/../fixtures/booking
for kind in level native renewal reti; do
    cp "$out/$kind/cli.txn" "$dest/$kind/"
    jq . "$out/$kind/params.json" > "$dest/$kind/params.json"
    jq . "$out/$kind/state.json" > "$dest/$kind/state.json"
done
cp "$out/env" "$dest/env"
echo "recaptured $dest from NodeUp $tag"
