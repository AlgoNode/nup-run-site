// Voting grouped by version on a gate with release bundles, from calls and boxes built with the release's ARC-56
// (NodeUp 0.5.8, src/generated). The operator's ask: "the nup.run governance site should group voting
// sessions (current and historical) by version", and "the version should be on chain".
import { expect, test } from 'bun:test'
import algosdk from 'algosdk'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { concat, hex, utf8 } from '../src/chain'
import { type Ballot, decodeProposal, decodeReleaseBox } from '../src/contract'
import arc from '../src/generated/Updater.arc56.json'
import type { GateBoxes } from '../src/read/boxes'
import { derive, makeAbi } from '../src/read/history'
import type { Labels } from '../src/read/manifest'
import { Proposals } from '../src/read/Panels'
import { byVersion } from '../src/read/versions'
import { calls, itob } from './calls'

const t = test
const { event, call, ballot } = calls(arc as unknown as Parameters<typeof calls>[0])
const seats = Array.from({ length: 5 }, (_, i) => algosdk.encodeAddress(new Uint8Array(32).fill(i + 1)))
const robot = algosdk.encodeAddress(new Uint8Array(32).fill(9))
const d = (n: number) => new Uint8Array(32).fill(n)
const [T1, T2, T3, T4] = [d(0x11), d(0x12), d(0x13), d(0x14)]
const [M1, M2, M3, M4] = [d(0xa1), d(0xa2), d(0xa3), d(0xa4)]
const R = d(0xcc)

const masksOf = (ds: Uint8Array[]) => concat(ds.map((_, i) => itob(1n << BigInt(i))))
const box = (manifest: Uint8Array, v: [number, number, number], digests: Uint8Array[], flags = 0) =>
  decodeProposal(
    concat([utf8('p'), manifest, Uint8Array.of(flags)]),
    concat([...v.map((x) => itob(BigInt(x))), ...digests, masksOf(digests)]),
  )
const proposed = (by: string, auto: number, v: [number, number, number], m: Uint8Array, ds: Uint8Array[], flags = 0) =>
  call(
    by,
    'proposeRelease',
    [...v.map(BigInt), m, concat(ds), flags, masksOf(ds)],
    [event('ReleaseProposed', [by, auto, ...v, m, concat(ds), flags, masksOf(ds)])],
  )

t('release proposals group the voting sessions by their on-chain version, open ones first', () => {
  const s = seats as [string, string, string, string, string]
  const a1 = ballot('approveRelease', 1n, T1, M1, Uint8Array.of(0))
  const a3 = ballot('approveRelease', 2n, T3, M3, Uint8Array.of(0))
  // setPolicy (format 4 and later) carries the whole policy: growth reserve 800 basis points.
  const growth = ballot('setPolicy', 2n, ...[15n, 20n, 10_000n, 800n, 30_900n].map(itob))
  const history = [
    proposed(s[0], 0, [4, 3, 0], M4, [T4]),
    proposed(robot, 1, [4, 4, 1], M1, [T1, T2]),
    ...[0, 1, 2].map((i) =>
      call(
        s[i] as string,
        'approveRelease',
        [1n, T1, M1, 0],
        [event('Vote', [1n, i, a1]), ...(i === 2 ? [event('ReleaseApproved', [1n, T1, M1, 0])] : [])],
      ),
    ),
    proposed(robot, 1, [4, 5, 0], M3, [T3]),
    call(s[0], 'approveRelease', [2n, T3, M3, 0], [event('Vote', [2n, 0n, a3])]),
    call(s[1], 'reject', [2n, T3, M3, 0], [event('Rejected', [2n, 1n, T3, M3, 0])]),
    call(robot, 'attestRelease', [T3, M3, 0, 1, R], [event('Attested', [robot, 1n, T3, M3, 1, R])]),
    call(s[3], 'setPolicy', [2n, ...[15n, 20n, 10_000n, 800n, 30_900n]], [event('Vote', [2n, 3n, growth])]),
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
    early: new Map(),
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
  expect(v460.proposals).toEqual([{ manifest: hex(M2), flags: 0, digests: [hex(d(0x15))], masks: [1n] }])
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
  const a = ballot('approveRelease', 1n, T1, M1, Uint8Array.of(0))
  const model = derive(
    [
      proposed(seats[0] as string, 0, [5, 0, 0], M1, [T1]),
      call(seats[0] as string, 'approveRelease', [1n, T1, M1, 0], [event('Vote', [1n, 0n, a])]),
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

test('one manifest, two bundles: each flags value is its own proposal, and a vote counts only for its bundle', () => {
  const s = seats as [string, string, string, string, string]
  const crit = ballot('approveRelease', 1n, T1, M1, Uint8Array.of(3))
  const plain = ballot('approveRelease', 1n, T1, M1, Uint8Array.of(0))
  expect(hex(crit)).not.toBe(hex(plain))
  const model = derive(
    [
      proposed(s[0], 0, [5, 1, 1], M1, [T1, T2], 0),
      proposed(s[1], 0, [5, 1, 1], M1, [T1, T2], 3),
      call(s[0], 'approveRelease', [1n, T1, M1, 3], [event('Vote', [1n, 0n, crit])]),
    ],
    makeAbi(arc),
  )
  const boxes: GateBoxes = {
    releases: [],
    proposals: [box(M1, [5, 1, 1], [T1, T2], 0), box(M1, [5, 1, 1], [T1, T2], 3)].filter((p) => p !== null),
    holds: new Map(),
    calendar: null,
    early: new Map(),
  }
  const ballots: (Ballot | null)[] = [{ kind: 'approve', hash: hex(crit) }, null, null, null, null]
  const [g] = byVersion(model, boxes, new Map(), { ballots, sequence: 1n, round: 10 }).versions
  expect(g?.proposals.map((p) => [p.flags, p.by])).toEqual([
    [0, s[0]],
    [3, s[1]],
  ])
  const t1 = g?.digests.filter((x) => x.target === hex(T1)).map((x) => [x.flags, x.state, x.tally?.approvals])
  expect(t1).toContainEqual([3, 'open', [0]])
  expect(t1?.find(([f]) => f === 0)?.[2] ?? []).toEqual([])
})

// 5.1.2 on mainnet: proposed as a consensus upgrade, then proposed and approved again without the flag.
test('a proposal is replaced only when all its binaries are approved with other flags and no current ballot is for it', () => {
  const s = seats as [string, string, string, string, string]
  const old = ballot('approveRelease', 2n, T1, M1, Uint8Array.of(2))
  const model = derive(
    [
      proposed(s[0], 0, [5, 1, 2], M1, [T1, T2], 0),
      call(s[1], 'reject', [2n, T1, M1, 2], [event('Rejected', [2n, 1n, T1, M1, 2])]),
      call(s[0], 'approveRelease', [2n, T1, M1, 2], [event('Vote', [2n, 0n, old])]),
    ],
    makeAbi(arc),
  )
  const release = (target: Uint8Array, manifest: Uint8Array, flags: number) =>
    decodeReleaseBox(
      concat([utf8('t'), target]),
      concat([d(0xee), manifest, Uint8Array.of(flags), ...[5n, 1n, 2n, 1n].map(itob)]),
    )
  const run = (
    releases: ReturnType<typeof release>[],
    ballots: (Ballot | null)[] = [null, null, null, null, null],
    sequence = 2n,
  ) => {
    const boxes: GateBoxes = {
      releases: releases.filter((r) => r !== null),
      proposals: [box(M1, [5, 1, 2], [T1, T2], 0), box(M1, [5, 1, 2], [T1, T2], 2)].filter((p) => p !== null),
      holds: new Map(),
      calendar: null,
      early: new Map(),
    }
    const [g] = byVersion(model, boxes, new Map(), { ballots, sequence, round: 10 }).versions
    return g?.proposals ?? []
  }
  const flags = (ps: ReturnType<typeof run>) => ps.filter((p) => p.replaced).map((p) => p.flags)
  const both = [release(T1, M1, 0), release(T2, M1, 0)]
  const vote = (kind: Ballot['kind'], hash: Uint8Array) => [{ kind, hash: hex(hash) }, null, null, null, null]
  expect(flags(run(both))).toEqual([2])
  expect(flags(run([]))).toEqual([])
  expect(flags(run([release(T1, M1, 0)]))).toEqual([]) // T2 is not decided
  expect(flags(run([release(T1, M1, 0), release(T2, M1, 2)]))).toEqual([]) // T2 uses the old flags
  expect(flags(run([release(T1, M2, 0), release(T2, M2, 0)]))).toEqual([]) // another manifest
  expect(flags(run(both, vote('approve', old)))).toEqual([]) // under vote now
  expect(flags(run(both, vote('reject', old)))).toEqual([])
  expect(flags(run(both, vote('approve', old), 3n))).toEqual([2]) // that vote is stale
  expect(flags(run(both, vote('approve', d(0x77))))).toEqual([]) // a ballot the history can't name

  const html = renderToStaticMarkup(createElement(Proposals, { list: run(both) }))
  const [current = '', folded = ''] = html.split('<details class="replaced">')
  expect(current).toContain('no flags')
  expect(current).not.toContain('consensus upgrade')
  expect(folded).toStartWith('<summary>Replaced proposals (1)</summary>')
  expect(folded).toContain('consensus upgrade')
  expect(folded).toContain('replaced, not in use')
  expect(folded).toContain('proposer not loaded; scan older rounds to find it')
  expect(renderToStaticMarkup(createElement(Proposals, { list: run([]) }))).not.toContain('Replaced')
})
