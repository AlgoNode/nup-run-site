#!/usr/bin/env bash
# Run only against the disposable dev-mode network created by the pinned NodeUp release.
# Requires the CLI test dependencies, Bun, util-linux script and a NodeUp checkout with the v0.5.14 tag (format 5 gate).
# The updater refuses to run next to another algod: run it in its own PID namespace as the current user (algod
# refuses root), e.g. TMPDIR=<scratch> unshare --map-current-user -pf --mount-proc bash test/ledger/delegate.sh <repo>
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
repo=${1:-$here/../../../../nodeup}
git -C "$repo" archive v0.5.14 | tar -xf - -C "$scratch"
cd "$scratch"
# Use the installer's actual Ed25519 generator in an isolated PTY. Keep the temporary
# mnemonic in the test network directory only. Discard its QR, never send it to the browser.
cat > tests/generate.sh <<'SCRIPT'
set -eu
source "$root/lib/booking.sh"
source "$root/lib/delegation.sh"
bin=$lab/bin
enroll_mode=ed25519
enroll_assume_yes=1
enroll_mnemonic_out=$lab/test-only.words
select_delegation_address > "$lab/test-only.address"
SCRIPT
sed -i '
  /^goal network start/i algocfg set -d "$ALGORAND_DATA" -p DisableAPIAuth -v true\
algocfg set -d "$ALGORAND_DATA" -p EnableDeveloperAPI -v true
  /^goal network start/a touch "$ALGORAND_DATA/algod.token"
  /^make_request 0 "$delegate" 900 "$scope"$/,$d
' tests/delegation-registry.sh
# Two more online accounts on the node, 12,000 ALGO each: together a small validator.
sed -i 's/"Stake":99.5,"Online":true}/"Stake":99.49976,"Online":true},{"Name":"Small1","Stake":0.00012,"Online":true},{"Name":"Small2","Stake":0.00012,"Online":true}/
  s/{"Name":"Validator","ParticipationOnly":false}/&,{"Name":"Small1","ParticipationOnly":false},{"Name":"Small2","ParticipationOnly":false}/' \
  tests/delegation-registry.sh
# Reuse the release's native and Réti setup. The SPA provides the booking and level groups.
sed -n '/^assign_pool() {/,/^reti_grant=/p' tests/unsigned-booking.sh > tests/pool.sh
cat >> tests/delegation-registry.sh <<'SCRIPT'
root="$root" lab="$lab" script -qec 'bash "$root/tests/generate.sh"' /dev/null >/dev/null
grant_delegate=$(cat "$lab/test-only.address")
source "$root/tests/private-grants.sh"
delegation=$app
private_grant "$owner" "$grant_delegate" "$scope" >/dev/null
source "$root/tests/pool.sh"
printf '%s\n' "gate=$gate" "registry=$app" "reti=$reti" "owner=$owner" "delegate=$grant_delegate" > "$lab/env"
for n in 1 2; do jq -r --arg n "$n" '.alloc[]|select(.comment=="Small"+$n)|"small\($n)=\(.addr)"' "$ALGORAND_DATA/genesis.json"; done >> "$lab/env"
TMPDIR="$lab" NUP_ALGOD="http://$endpoint" bun "$NUP_E2E" "$lab/env" < "$lab/test-only.words"
SCRIPT
NUP_E2E="${NUP_E2E:-$here/booking-e2e.ts}" bash tests/delegation-registry.sh
