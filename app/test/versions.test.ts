// Voting grouped by version on a gate with release proposals, from calls and boxes built with the next contract's
// ARC-56 (NUP_DEV_RELEASE, skipped when unset). The operator's ask: "the nup.run governance site should group voting
// sessions (current and historical) by version", and "the version should be on chain".
import { expect, test } from 'bun:test'
import algosdk from 'algosdk'
import { concat, hex, utf8 } from '../src/chain'
import { type Ballot, decodeProposal, decodeReleaseBox } from '../src/contract'
import type { GateBoxes } from '../src/read/boxes'
import { derive, makeAbi } from '../src/read/history'
import type { Labels } from '../src/read/manifest'
import { byVersion } from '../src/read/versions'
import { calls, itob } from './calls'

const dir = process.env.NUP_DEV_RELEASE
const arc = dir ? await Bun.file(`${dir}/contract/Updater.arc56.json`).json() : null
const t = dir ? test : test.skip
const { event, call, ballot } = calls(arc)
const seats = Array.from({ length: 5 }, (_, i) => algosdk.encodeAddress(new Uint8Array(32).fill(i + 1)))
const robot = algosdk.encodeAddress(new Uint8Array(32).fill(9))
const d = (n: number) => new Uint8Array(32).fill(n)
const [T1, T2, T3, T4] = [d(0x11), d(0x12), d(0x13), d(0x14)]
const [M1, M2, M3, M4] = [d(0xa1), d(0xa2), d(0xa3), d(0xa4)]
const R = d(0xcc)

const box = (manifest: Uint8Array, v: [number, number, number], digests: Uint8Array[]) =>
  decodeProposal(concat([utf8('p'), manifest]), concat([...v.map((x) => itob(BigInt(x))), ...digests]))
const proposed = (by: string, auto: number, v: [number, number, number], m: Uint8Array, ds: Uint8Array[]) =>
  call(
    by,
    'proposeRelease',
    [...v.map(BigInt), m, concat(ds)],
    [event('ReleaseProposed', [by, auto, ...v, m, concat(ds)])],
  )

t('release proposals group the voting sessions by their on-chain version, open ones first', () => {
  const s = seats as [string, string, string, string, string]
  const a1 = ballot('approveRelease', 1n, T1, M1)
  const a3 = ballot('approveRelease', 2n, T3, M3)
  const growth = ballot('setGrowthReserve', 2n, itob(800n))
  const history = [
    proposed(s[0], 0, [4, 3, 0], M4, [T4]),
    proposed(robot, 1, [4, 4, 1], M1, [T1, T2]),
    ...[0, 1, 2].map((i) =>
      call(
        s[i] as string,
        'approveRelease',
        [1n, T1, M1],
        [event('Vote', [1n, i, a1]), ...(i === 2 ? [event('ReleaseApproved', [1n, T1, M1])] : [])],
      ),
    ),
    proposed(robot, 1, [4, 5, 0], M3, [T3]),
    call(s[0], 'approveRelease', [2n, T3, M3], [event('Vote', [2n, 0n, a3])]),
    call(s[1], 'reject', [2n, T3, M3], [event('Rejected', [2n, 1n, T3, M3])]),
    call(robot, 'attestRelease', [T3, M3, 1, R], [event('Attested', [robot, 1n, T3, M3, 1, R])]),
    call(s[3], 'setGrowthReserve', [2n, 800n], [event('Vote', [2n, 3n, growth])]),
    call(s[4], 'checkIn', [], [event('CheckedIn', [4n])]),
  ]
  const model = derive(history, makeAbi(arc))
  expect(model.items.find((i) => i.kind === 'propose')?.parts).toContainEqual(' (automated attester) proposed ')
  // M2 is proposed on chain (box) but its event is not in the history read yet.
  const boxes: GateBoxes = {
    releases: [decodeReleaseBox(concat([utf8('t'), T1]), concat([d(0xee), M1]))].filter((r) => r !== null),
    proposals: [
      box(M1, [4, 4, 1], [T1, T2]),
      box(M2, [4, 6, 0], [d(0x15)]),
      box(M3, [4, 5, 0], [T3]),
      box(M4, [4, 3, 0], [T4]),
    ].filter((p) => p !== null),
    holds: new Map(),
    calendar: null,
  }
  // The mirror's manifest for M3 claims another version: the on-chain one wins.
  const labels: Labels = new Map([[hex(M3), { state: 'ok', version: '9.9.9', platforms: ['linux-amd64-deb'] }]])
  const ballots: (Ballot | null)[] = [
    { kind: 'approve', hash: hex(a3) },
    { kind: 'reject', hash: hex(a3) },
    null,
    { kind: 'approve', hash: hex(growth) },
    null,
  ]
  const { versions, other } = byVersion(model, boxes, labels, { ballots, sequence: 2n, round: 2000 })
  // Open: 4.6.0 (proposed, no votes yet), 4.5.0 (ballot), 4.4.1 (T2 still awaiting). 4.3.0 was never approved and is
  // older than the newest approved version, so it is history.
  expect(versions.map((g) => [g.version, g.source, g.open])).toEqual([
    ['4.6.0', 'chain', true],
    ['4.5.0', 'chain', true],
    ['4.4.1', 'chain', true],
    ['4.3.0', 'chain', false],
  ])
  const [v460, v450, v441, v430] = versions as [
    (typeof versions)[0],
    (typeof versions)[0],
    (typeof versions)[0],
    (typeof versions)[0],
  ]
  expect(v460.proposals).toEqual([{ manifest: hex(M2), digests: [hex(d(0x15))] }])
  expect(v460.digests.map((x) => x.state)).toEqual(['awaiting'])
  expect(v450.proposals[0]).toMatchObject({ by: robot, automated: true, manifest: hex(M3) })
  expect(v450.digests[0]).toMatchObject({ target: hex(T3), state: 'open' })
  expect(v450.digests[0]?.tally).toMatchObject({ approvals: [0], rejects: [1], needed: 4 })
  expect(v450.attestations.map((a) => a.verdict)).toEqual([1])
  expect(v450.items.map((i) => i.kind)).toEqual(['attest', 'reject', 'vote', 'propose'])
  expect(v441.digests.map((x) => [x.target, x.state])).toEqual([
    [hex(T1), 'approved'],
    [hex(T2), 'awaiting'],
  ])
  expect(v441.digests[0]?.approval).toMatchObject({ round: expect.any(Number) })
  expect(v441.items.map((i) => i.kind)).toEqual(['decision', 'vote', 'vote', 'vote', 'propose'])
  expect(v430.digests.map((x) => x.state)).toEqual(['awaiting'])
  // Matters that are not about a release stay out of the versions.
  expect(other.map((i) => i.kind)).toEqual(['check-in', 'vote'])
})

t('rejects that leave too few seats mark the ballot rejected', () => {
  const a = ballot('approveRelease', 1n, T1, M1)
  const model = derive(
    [
      proposed(seats[0] as string, 0, [5, 0, 0], M1, [T1]),
      call(seats[0] as string, 'approveRelease', [1n, T1, M1], [event('Vote', [1n, 0n, a])]),
    ],
    makeAbi(arc),
  )
  const ballots: (Ballot | null)[] = [
    { kind: 'approve', hash: hex(a) },
    { kind: 'reject', hash: hex(a) },
    { kind: 'reject', hash: hex(a) },
    null,
    null,
  ]
  const g = byVersion(model, null, new Map(), { ballots, sequence: 1n, round: 1 }).versions[0]
  expect(g).toMatchObject({ version: '5.0.0', source: 'chain', open: true })
  expect(g?.digests[0]?.state).toBe('rejected')
})
