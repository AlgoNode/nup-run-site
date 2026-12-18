// History and tally on the release-tiers gate (reject, hold, abstain, checkIn, attestRelease, autoattest), from calls
// built with the release's ARC-56 (NodeUp 0.5.8, src/generated). Release ballots carry the bundle's flags byte.

import { expect, test } from 'bun:test'
import algosdk from 'algosdk'
import { hex } from '../src/chain'
import { type Ballot, decodeGlobal, num } from '../src/contract'
import arc from '../src/generated/Updater.arc56.json'
import { derive, makeAbi, releaseBallot } from '../src/read/history'
import { ballotStatus, openProposals, tally } from '../src/read/tally'
import { calls as helpers, itob, sha } from './calls'
import { syntheticState } from './state'

const t = test
const { method, event, call } = helpers(arc as unknown as Parameters<typeof helpers>[0])
const seats = Array.from({ length: 5 }, (_, i) => algosdk.encodeAddress(new Uint8Array(32).fill(i + 1)))
const robot = algosdk.encodeAddress(new Uint8Array(32).fill(9))

const T = new Uint8Array(32).fill(0xaa)
const M = new Uint8Array(32).fill(0xbb)
const R = new Uint8Array(32).fill(0xcc)
const F = Uint8Array.of(1) // critical

t('the release ballot hashes the flags byte: sha256(selector ‖ itob(seq) ‖ target ‖ manifest ‖ flags)', () => {
  const abi = makeAbi(arc)
  const expected = sha(method('approveRelease').getSelector(), itob(1n), T, M, F)
  expect(releaseBallot(abi, 1n, T, M, 1)).toBe(hex(expected))
  expect(releaseBallot(abi, 1n, T, M, 0)).not.toBe(hex(expected))
})

t('5 seats: one reject raises the threshold, holds and attestations show, abstain keeps the ballot', () => {
  const abi = makeAbi(arc)
  const approve = sha(method('approveRelease').getSelector(), itob(1n), T, M, F)
  // Format 4 and later vote the whole policy at once (setPolicy); the growth reserve goes to 800 basis points.
  const growth = sha(method('setPolicy').getSelector(), itob(1n), ...[15n, 20n, 10_000n, 800n, 30_900n].map(itob))
  const calls = [
    call(seats[0] as string, 'approveRelease', [1n, T, M, 1], [event('Vote', [1n, 0n, approve])]),
    call(seats[1] as string, 'reject', [1n, T, M, 1], [event('Rejected', [1n, 1n, T, M, 1])]),
    call(seats[2] as string, 'hold', [T], [event('Held', [2n, T, 40_000n])]),
    call(robot, 'attestRelease', [T, M, 1, 0, R], [event('Attested', [robot, 1n, T, M, 0, R])]),
    call(seats[3] as string, 'checkIn', [], [event('CheckedIn', [3n])]),
    call(seats[4] as string, 'approveRelease', [1n, T, M, 1], [event('Vote', [1n, 4n, approve])]),
    call(seats[4] as string, 'abstain', [1n], [event('Abstained', [1n, 4n])]),
    call(
      seats[3] as string,
      'setPolicy',
      [1n, ...[15n, 20n, 10_000n, 800n, 30_900n]],
      [event('Vote', [1n, 3n, growth])],
    ),
  ]
  // Calls arrive in any order and twice (versions + block scan); derive dedups and orders them.
  const model = derive([...calls].reverse().concat(calls.slice(0, 2)), abi)
  expect(model.items.map((i) => i.kind)).toEqual([
    'vote',
    'abstain',
    'vote',
    'check-in',
    'attest',
    'hold',
    'reject',
    'vote',
  ])
  expect(model.attestations).toEqual([
    {
      round: 1003,
      txid: 'TX4',
      by: robot,
      automated: true,
      target: hex(T),
      manifest: hex(M),
      flags: 1,
      verdict: 0,
      report: hex(R),
    },
  ])
  const open = openProposals(model.proposals, 1n)
  expect(open.map((p) => p.method).sort()).toEqual(['approveRelease', 'setPolicy'])
  const release = open.find((p) => p.method === 'approveRelease')
  expect(release).toMatchObject({ ballot: hex(approve), target: hex(T), manifest: hex(M), flags: 1 })
  // State after these calls: seat 0 and 4 approve, seat 1 rejects, seat 2 holds (no ballot), seat 3 votes the policy.
  const ballots: (Ballot | null)[] = [
    { kind: 'approve', hash: hex(approve) },
    { kind: 'reject', hash: hex(approve) },
    null,
    { kind: 'approve', hash: hex(growth) },
    { kind: 'approve', hash: hex(approve) },
  ]
  const hold = [{ holder: seats[2] as string, until: 40_000n }]
  expect(tally(ballots, hex(approve), hold)).toEqual({
    approvals: [0, 4],
    rejects: [1],
    counted: 1,
    needed: 4,
    holds: hold,
  })
  // Without the reject the threshold is 3 of 5.
  expect(tally([ballots[0] ?? null, null, null, null, ballots[4] ?? null], hex(approve)).needed).toBe(3)
  expect(ballotStatus(ballots[1] ?? null, model.proposals, 1n)).toMatchObject({ kind: 'current', reject: true })
  // After a decision the sequence moves on and the remaining ballots are stale.
  expect(ballotStatus(ballots[3] ?? null, model.proposals, 2n).kind).toBe('stale')
})

t('a decision marks the proposal decided and records the approval', () => {
  const abi = makeAbi(arc)
  const approve = sha(method('approveRelease').getSelector(), itob(1n), T, M, F)
  const model = derive(
    [
      call(seats[0] as string, 'approveRelease', [1n, T, M, 1], [event('Vote', [1n, 0n, approve])], 10),
      call(
        seats[1] as string,
        'approveRelease',
        [1n, T, M, 1],
        [
          event('HoldEnded', [seats[1] as string, T]),
          event('Vote', [1n, 1n, approve]),
          event('ReleaseApproved', [1n, T, M, 1]),
        ],
        11,
      ),
    ],
    abi,
  )
  expect(model.items.map((i) => i.kind)).toEqual(['decision', 'vote', 'hold-end', 'vote'])
  expect(model.proposals.get(hex(approve))?.decided?.round).toBe(11)
  expect(model.approvals.get(hex(T))).toMatchObject({ round: 11, sequence: 1n, manifest: hex(M), flags: 1 })
  expect(openProposals(model.proposals, 2n)).toEqual([])
})

t('roster and automated attester changes list the addresses from the call', () => {
  const abi = makeAbi(arc)
  const keys = [robot]
  const enc = algosdk.ABIType.from('address[]').encode(keys)
  const ballot = sha(method('setAutoAttesters').getSelector(), itob(3n), enc, itob(2n))
  const model = derive(
    [
      call(
        seats[0] as string,
        'setAutoAttesters',
        [3n, keys, 2n],
        [event('Vote', [3n, 0n, ballot]), event('AutoAttestersChanged', [3n, sha(enc), 2n])],
      ),
    ],
    abi,
  )
  const decision = model.items[0]
  expect(decision?.kind).toBe('decision')
  expect(decision?.parts).toContainEqual({ addr: robot })
  expect(decision?.parts).toContainEqual('; 2 vouches open early')
})

t('format 5: setup on a pre-minted app ID, a setPolicy and a setBootstrap decision', () => {
  const abi = makeAbi(arc)
  const guardianAddr = algosdk.encodeAddress(new Uint8Array(32).fill(8))
  const policy = [15n, 20n, 10_000n, 800n, 30_900n]
  const policyBallot = sha(method('setPolicy').getSelector(), itob(1n), ...policy.map(itob))
  const sh = new TextEncoder().encode('echo unix')
  const ps1 = new TextEncoder().encode('Write-Output windows')
  const local = new TextEncoder().encode('ab'.repeat(32))
  const digests = [sha(sh), sha(ps1), local]
  const bootBallot = sha(method('setBootstrap').getSelector(), itob(2n), ...digests)
  const model = derive(
    [
      // The minter's placeholder update installs the program: no method, no arguments.
      {
        ...call(robot, 'setup', [seats, guardianAddr, 2_714_516_089n, 3_817_328_145n, 900n], [], 29),
        txid: 'UPD',
        appArgs: [],
        update: true,
      },
      call(robot, 'setup', [seats, guardianAddr, 2_714_516_089n, 3_817_328_145n, 900n], [], 30),
      call(
        seats[0] as string,
        'setPolicy',
        [1n, ...policy],
        [event('Vote', [1n, 0n, policyBallot]), event('PolicyChanged', [1n, ...policy])],
        31,
      ),
      call(
        seats[1] as string,
        'setBootstrap',
        [2n, sh, ps1, local],
        [event('Vote', [2n, 1n, bootBallot]), event('BootstrapChanged', [2n, ...digests])],
        32,
      ),
    ],
    abi,
  )
  expect(model.unknown).toBe(0)
  const text = (i: (typeof model.items)[0] | undefined) =>
    i?.parts.map((p) => (typeof p === 'string' ? p : 'addr' in p ? p.addr : p.target)).join('')
  expect(text(model.items.find((i) => i.kind === 'upgrade'))).toBe(
    `${robot} replaced the gate program (application update)`,
  )
  const setup = model.items.find((i) => i.kind === 'create')
  expect(text(setup)).toBe(
    `Gate set up by ${robot}: 5 seats, guardian ${guardianAddr}, Réti registry 2714516089, delegation registry 3817328145, upgrade wait 900 s`,
  )
  expect(model.proposals.get(hex(policyBallot))?.decided?.round).toBe(31)
  expect(text(model.items.find((i) => i.kind === 'vote' && i.round === 31))).toContain(
    'policy: small validators 15 / 20 per hour below 1.0000% of online stake, growth reserve 8%, hold length 30,900 rounds',
  )
  expect(model.proposals.get(hex(bootBallot))?.decided?.round).toBe(32)
  expect(text(model.items.find((i) => i.kind === 'vote' && i.round === 32))).toContain(
    `install.sh sha256 ${hex(sha(sh)).slice(0, 12)}…, install.ps1 sha256 ${hex(sha(ps1)).slice(0, 12)}…, nup-local.html sha256 abababababab…`,
  )
  expect(model.items.filter((i) => i.kind === 'decision').map((i) => i.round)).toEqual([32, 31])
})

t('state of the next contract: seen (last active round per seat) and holdRounds', () => {
  const seen = new Uint8Array(88)
  new DataView(seen.buffer).setBigUint64(0, 70_000_000n)
  new DataView(seen.buffer).setBigUint64(16, 69_000_000n)
  const s = decodeGlobal(
    syntheticState([
      { key: new TextEncoder().encode('seen'), bytes: seen },
      { key: new TextEncoder().encode('holdRounds'), uint: 30_900 },
    ]),
    arc,
  )
  expect(s.seen).toEqual([70_000_000n, 0n, 69_000_000n])
  expect(num(s, 'holdRounds')).toBe(30_900n)
})

t('release-tiers events: early vouch and block, upgrade approved, cancelled, carried out, renounced', () => {
  const abi = makeAbi(arc)
  const [A, C, P] = [new Uint8Array(32).fill(0x61), new Uint8Array(32).fill(0x62), new Uint8Array(32).fill(0x63)]
  const decision = [A, C, P, 3, 17, 44, 3] as const
  const up = sha(method('approveUpgrade').getSelector(), itob(4n), itob(0n), A, C, P, Uint8Array.of(3, 17, 44, 3))
  const cancel = sha(method('cancelUpgrade').getSelector(), itob(5n), itob(0n))
  const model = derive(
    [
      call(
        robot,
        'attestRelease',
        [T, M, 1, 1, R],
        [event('Attested', [robot, 1n, T, M, 1, R]), event('EarlyVouched', [T, M, 0n])],
        20,
      ),
      call(seats[0] as string, 'hold', [T], [event('EarlyBlocked', [T]), event('Held', [4n, T, 40_000n])], 21),
      call(
        seats[0] as string,
        'approveUpgrade',
        [4n, 0n, ...decision],
        [event('Vote', [4n, 0n, up]), event('UpgradeApproved', [4n, 0n, ...decision, 1_900_000_000n, 0n])],
        22,
      ),
      call(
        seats[1] as string,
        'cancelUpgrade',
        [5n, 0n],
        [event('Vote', [5n, 1n, cancel]), event('UpgradeCancelled', [5n, 0n])],
        23,
      ),
      call(seats[2] as string, 'upgrade', [], [event('Upgraded', [A, C, P, 3])], 24),
      call(seats[2] as string, 'renounce', [], [event('Renounced', [1_900_000_100n])], 25),
    ],
    abi,
  )
  const text = (k: string) =>
    model.items
      .filter((i) => i.kind === k)
      .map((i) => i.parts.map((p) => (typeof p === 'string' ? p : 'addr' in p ? p.addr : p.target)).join(''))
  expect(text('vouch')).toEqual([`Automated attester u0 vouched for an early install of ${hex(T)}`])
  expect(text('early-block')).toEqual([`The early path of ${hex(T)} is closed for good`])
  expect(text('upgrade')).toEqual([
    'The gate was upgraded to approval program 616161616161… (format 3, source 636363636363…)',
  ])
  expect(text('renounce')).toEqual(['Contract upgrades were given up for good'])
  const decisions = model.items.filter((i) => i.kind === 'decision').map((i) => i.parts.join(''))
  expect(decisions.some((d) => d.includes('upgrade the gate to approval program 616161616161… (format 3)'))).toBe(true)
  expect(decisions.some((d) => d.includes('cancel the pending upgrade of the gate'))).toBe(true)
  expect(model.proposals.get(hex(up))?.decided?.round).toBe(22)
})
