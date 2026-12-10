import { sha512_256 } from '@noble/hashes/sha2.js'
// History and tally for the next contract (reject, hold, abstain, checkIn, attestRelease, autoattest), from calls
// built with that contract's ARC-56. Set NUP_DEV_RELEASE to a staged release dir (contract/Updater.arc56.json);
// skipped when unset, because no released NodeUp ships that ABI yet.

import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import algosdk from 'algosdk'
import { hex } from '../src/chain'
import { type Ballot, decodeGlobal, num } from '../src/contract'
import { derive, makeAbi, releaseBallot } from '../src/read/history'
import type { GateCall } from '../src/read/source'
import { ballotStatus, openProposals, tally } from '../src/read/tally'
import { syntheticState } from './state'

const dir = process.env.NUP_DEV_RELEASE
const arc = dir ? await Bun.file(`${dir}/contract/Updater.arc56.json`).json() : null
const t = dir ? test : test.skip

type EventJson = { name: string; args: { type: string }[] }
const methods = arc
  ? (arc.methods as ConstructorParameters<typeof algosdk.ABIMethod>[0][]).map((m) => new algosdk.ABIMethod(m))
  : []
const method = (name: string) => methods.find((m) => m.name === name) as algosdk.ABIMethod
const seats = Array.from({ length: 5 }, (_, i) => algosdk.encodeAddress(new Uint8Array(32).fill(i + 1)))
const robot = algosdk.encodeAddress(new Uint8Array(32).fill(9))

function event(name: string, values: algosdk.ABIValue[]): Uint8Array {
  const e = (arc.events as EventJson[]).find((x) => x.name === name) as EventJson
  const types = e.args.map((a) => a.type).join(',')
  // ARC-28: SHA-512/256 of "Name(types)" without a return type (the compiled contract logs 0446ba9d for
  // GrowthReserveChanged(uint64,uint64)).
  const sel = sha512_256(new TextEncoder().encode(`${name}(${types})`)).slice(0, 4)
  return Uint8Array.from([...sel, ...algosdk.ABIType.from(`(${types})`).encode(values)])
}

let n = 0
function call(sender: string, name: string, args: algosdk.ABIValue[], logs: Uint8Array[], round = 1000 + n): GateCall {
  const m = method(name)
  n++
  return {
    round,
    time: 1_800_000_000 + round,
    txid: `TX${n}`,
    sender,
    appArgs: [
      m.getSelector(),
      ...m.args.map((a, i) => (a.type as algosdk.ABIType).encode(args[i] as algosdk.ABIValue)),
    ],
    logs,
    create: false,
  }
}

const sha = (...parts: Uint8Array[]) => new Uint8Array(createHash('sha256').update(Buffer.concat(parts)).digest())
const itob = (v: bigint) => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, v)
  return b
}
const T = new Uint8Array(32).fill(0xaa)
const M = new Uint8Array(32).fill(0xbb)
const R = new Uint8Array(32).fill(0xcc)

t('the reject ballot is "-" before the approveRelease ballot (contract reject())', () => {
  const abi = makeAbi(arc)
  const expected = sha(method('approveRelease').getSelector(), itob(1n), T, M)
  expect(releaseBallot(abi, 1n, T, M)).toBe(hex(expected))
})

t('5 seats: one reject raises the threshold, holds and attestations show, abstain keeps the ballot', () => {
  const abi = makeAbi(arc)
  const approve = sha(method('approveRelease').getSelector(), itob(1n), T, M)
  const growth = sha(method('setGrowthReserve').getSelector(), itob(1n), itob(800n))
  const calls = [
    call(seats[0] as string, 'approveRelease', [1n, T, M], [event('Vote', [1n, 0n, approve])]),
    call(seats[1] as string, 'reject', [1n, T, M], [event('Rejected', [1n, 1n, T, M])]),
    call(seats[2] as string, 'hold', [T], [event('Held', [2n, T, 40_000n])]),
    call(robot, 'attestRelease', [T, M, 0, R], [event('Attested', [robot, 1n, T, M, 0, R])]),
    call(seats[3] as string, 'checkIn', [], [event('CheckedIn', [3n])]),
    call(seats[4] as string, 'approveRelease', [1n, T, M], [event('Vote', [1n, 4n, approve])]),
    call(seats[4] as string, 'abstain', [1n], [event('Abstained', [1n, 4n])]),
    call(seats[3] as string, 'setGrowthReserve', [1n, 800n], [event('Vote', [1n, 3n, growth])]),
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
      verdict: 0,
      report: hex(R),
    },
  ])
  const open = openProposals(model.proposals, 1n)
  expect(open.map((p) => p.method).sort()).toEqual(['approveRelease', 'setGrowthReserve'])
  const release = open.find((p) => p.method === 'approveRelease')
  expect(release).toMatchObject({ ballot: hex(approve), target: hex(T), manifest: hex(M) })
  // State after these calls: seat 0 and 4 approve, seat 1 rejects, seat 2 holds (no ballot), seat 3 votes growth.
  const ballots: (Ballot | null)[] = [
    { kind: 'approve', hash: hex(approve) },
    { kind: 'reject', hash: hex(approve) },
    null,
    { kind: 'approve', hash: hex(growth) },
    { kind: 'approve', hash: hex(approve) },
  ]
  const hold = [{ address: seats[2] as string, until: 40_000n }]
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
  const approve = sha(method('approveRelease').getSelector(), itob(1n), T, M)
  const model = derive(
    [
      call(seats[0] as string, 'approveRelease', [1n, T, M], [event('Vote', [1n, 0n, approve])], 10),
      call(
        seats[1] as string,
        'approveRelease',
        [1n, T, M],
        [
          event('HoldEnded', [seats[1] as string, T]),
          event('Vote', [1n, 1n, approve]),
          event('ReleaseApproved', [1n, T, M]),
        ],
        11,
      ),
    ],
    abi,
  )
  expect(model.items.map((i) => i.kind)).toEqual(['decision', 'vote', 'hold-end', 'vote'])
  expect(model.proposals.get(hex(approve))?.decided?.round).toBe(11)
  expect(model.approvals.get(hex(T))).toMatchObject({ round: 11, sequence: 1n, manifest: hex(M) })
  expect(openProposals(model.proposals, 2n)).toEqual([])
})

t('roster and automated attester changes list the addresses from the call', () => {
  const abi = makeAbi(arc)
  const keys = [robot]
  const enc = algosdk.ABIType.from('address[]').encode(keys)
  const ballot = sha(method('setAutoAttesters').getSelector(), itob(3n), enc)
  const model = derive(
    [
      call(
        seats[0] as string,
        'setAutoAttesters',
        [3n, keys],
        [event('Vote', [3n, 0n, ballot]), event('AutoAttestersChanged', [3n, sha(enc)])],
      ),
    ],
    abi,
  )
  const decision = model.items[0]
  expect(decision?.kind).toBe('decision')
  expect(decision?.parts).toContainEqual({ addr: robot })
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
