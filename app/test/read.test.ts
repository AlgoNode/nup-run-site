// Governance read against the live testnet gate 781261064 (snapshots in fixtures/, taken 2026-12-10): the history
// sources (time travel /versions + msgpack blocks, and the indexer fallback), the derived history, and the box and
// ballot decoders. Network calls are served from the snapshots.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { hex } from '../src/chain'
import { ballot, decodeCalendar, decodeGlobal, decodeHoldTable, decodeReleaseBox } from '../src/contract'
import { readBoxes } from '../src/read/boxes'
import { derive, makeAbi } from '../src/read/history'
import { readManifest, summarise } from '../src/read/manifest'
import { blockCalls, IndexerSource, pickSource, TimeTravelSource } from '../src/read/source'
import { ballotStatus, openProposals, tally } from '../src/read/tally'
import { byVersion } from '../src/read/versions'
import { calls } from './calls'
import gate from './fixtures/testnet-gate-781261064.json'
import snap from './fixtures/testnet-gate-781261064-history.json'
import old052 from './fixtures/updater-0.5.2.arc56.json'
import { seatKey, syntheticState } from './state'

const realFetch = globalThis.fetch
const manifests = new Map<string, Uint8Array>()
let versionsStatus = 200
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })

beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const p = url.pathname
    if (p.endsWith('/versions')) return versionsStatus === 200 ? json(snap.versions) : json({}, versionsStatus)
    if (p === '/v2/applications/781261064/boxes') return json(snap.boxes)
    const block = p.match(/^\/v2\/blocks\/(\d+)$/)
    if (block) {
      const b = (snap.blocks as Record<string, string>)[block[1] as string]
      return b
        ? new Response(Buffer.from(b, 'base64'), { headers: { 'content-type': 'application/msgpack' } })
        : json({}, 404)
    }
    if (p === '/v2/transactions' && url.hostname.includes('idx')) {
      if (url.searchParams.get('application-id') !== '781261064') return json({ message: 'unfiltered' }, 500)
      return json(url.searchParams.has('next') ? { transactions: [] } : snap.indexer)
    }
    if (url.hostname === 'nup.run' && p.startsWith('/m/')) {
      const body = manifests.get(p.slice(3, -5))
      return body ? new Response(Buffer.from(body)) : json({}, 404)
    }
    return json({ message: `unexpected ${url}` }, 599)
  }) as typeof fetch
})
afterAll(() => {
  globalThis.fetch = realFetch
})

const creation = {
  round: 70045577,
  txid: '3S4AGRS4DW2TOWC5WV6BQPOOH2WH54YZGTGLEIO7NRSGAXWFGEFQ',
  sender: 'COOP4HTKFJZCEZBDXCTCQBVIGOQXLBPNMBASVT3MYUCSDRZVYRVHFR6P2E',
  create: true,
}

test('a msgpack block yields the gate creation call with the id explorers show', async () => {
  const calls = await blockCalls(70045577, 781261064)
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ ...creation, time: 1796811611 })
  expect(calls[0]?.appArgs).toHaveLength(5)
})

test('time travel and the indexer return the same calls', async () => {
  const tt = await new TimeTravelSource(781261064).history()
  const ix = await new IndexerSource(781261064).history()
  expect(tt).toEqual(ix)
})

test('history source: time travel when /versions answers, the indexer on 403 or 404', async () => {
  expect((await pickSource(781261064)).name).toBe('time travel')
  for (const s of [403, 404]) {
    versionsStatus = s
    expect((await pickSource(781261064)).name).toBe('indexer')
  }
  versionsStatus = 200
})

// The operator's ask: ordinary users see past votes and who governs. On this gate the past is its creation.
// Gate 781261064 runs 0.5.2, retired by 781362887 (0.5.8): the app reads only the current gate, so its history is
// decoded here with the program's own ABI (test/fixtures/updater-0.5.2.arc56.json, from the nodeup v0.5.2 tag).
const oldAbi = () => makeAbi(old052)

test('past governance on the old gate: created by the guardian with three seats', async () => {
  const model = derive(await new TimeTravelSource(781261064).history(), oldAbi())
  expect(model.items).toHaveLength(1)
  const line = model.items[0]?.parts.map((p) => (typeof p === 'string' ? p : 'addr' in p ? p.addr : p.target)).join('')
  expect(line).toBe(
    'Gate created by COOP4HTKFJZCEZBDXCTCQBVIGOQXLBPNMBASVT3MYUCSDRZVYRVHFR6P2E: 3 seats, guardian COOP4HTKFJZCEZBDXCTCQBVIGOQXLBPNMBASVT3MYUCSDRZVYRVHFR6P2E, Réti registry 781261062',
  )
  expect(model.proposals.size).toBe(0)
  const s = decodeGlobal(gate.params as Parameters<typeof decodeGlobal>[0])
  expect(openProposals(model.proposals, 1n)).toEqual([])
  expect(s.ballots.map(ballot).map((b) => ballotStatus(b, model.proposals, 1n).kind)).toEqual(['none', 'none', 'none'])
})

test('the live gate has no release, hold or calendar boxes yet', async () => {
  const b = await readBoxes(781261064)
  expect(b.releases).toEqual([])
  expect(b.holds.size).toBe(0)
  expect(b.calendar).toBeNull()
})

test('ballots: approve, "-" reject, none', () => {
  const h = new Uint8Array(32).fill(7)
  expect(ballot(h)).toEqual({ kind: 'approve', hash: hex(h) })
  expect(ballot(Uint8Array.from([0x2d, ...h]))).toEqual({ kind: 'reject', hash: hex(h) })
  expect(ballot(null)).toBeNull()
})

test('tally: rejects raise the threshold only from 5 seats', () => {
  const a = { kind: 'approve' as const, hash: 'aa' }
  const r = { kind: 'reject' as const, hash: 'aa' }
  const other = { kind: 'approve' as const, hash: 'bb' }
  expect(tally([a, r, null], 'aa')).toMatchObject({ approvals: [0], rejects: [1], counted: 0, needed: 2 })
  expect(tally([a, r, a, other, null], 'aa')).toMatchObject({ approvals: [0, 2], rejects: [1], counted: 1, needed: 4 })
  expect(tally([a, a, a, null, null], 'aa').needed).toBe(3)
})

test('release, hold and calendar boxes', () => {
  const target = new Uint8Array(32).fill(1)
  const txid = new Uint8Array(32).fill(2)
  const manifest = new Uint8Array(32).fill(3)
  const r = decodeReleaseBox(Uint8Array.from([0x74, ...target]), Uint8Array.from([...txid, ...manifest]))
  expect(r).toEqual({
    target,
    approvalId: txid,
    approvalTx: 'AIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBA',
    manifest,
    flags: null,
    version: null,
    mask: null,
  })
  // Release tiers (0.5.8): txid ‖ manifest ‖ flags ‖ version (24) ‖ platform mask (8), 97 bytes.
  const tiers = Uint8Array.from([...txid, ...manifest, 5, ...[5, 1, 1, 0x55].flatMap((n) => [0, 0, 0, 0, 0, 0, 0, n])])
  expect(decodeReleaseBox(Uint8Array.from([0x74, ...target]), tiers)).toMatchObject({
    flags: 5,
    version: '5.1.1',
    mask: 0x55n,
  })
  expect(decodeReleaseBox(Uint8Array.from([0x48, ...target]), new Uint8Array(64))).toBeNull()
  const entry = (fill: number, until: number) => {
    const e = new Uint8Array(40)
    e.fill(fill, 0, 32)
    new DataView(e.buffer).setBigUint64(32, BigInt(until))
    return e
  }
  const table = decodeHoldTable(Uint8Array.from([...entry(0, 100), ...entry(0, 200)]))
  expect(table).toEqual([
    { holder: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ', until: 100n },
    { holder: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ', until: 200n },
  ])
  const cal = new Uint8Array(25 * 128)
  const dv = new DataView(cal.buffer)
  const now = 500_000 * 3600
  dv.setBigUint64(0, 500_000n) // hour 500,000 in row 500,000 % 25 = 0
  dv.setBigUint64(8, 12_000n)
  dv.setBigUint64(112, 3n)
  dv.setBigUint64(128, 499_999n) // a past hour
  const hours = decodeCalendar(cal, now)
  expect(hours.map((h) => h.hour)).toEqual(Array.from({ length: 25 }, (_, i) => 500_000 + i))
  expect(hours[0]).toMatchObject({ hour: 500_000, reserved: 12_000, starts: 3 })
  // Every other row is untagged or a past hour (499,999 sits in the row of 500,001): empty.
  expect(hours.slice(1).every((h) => h.reserved === 0 && h.starts === 0)).toBe(true)
})

test('manifest summary: version and the platforms carrying the target', () => {
  const m = {
    schema: 1,
    artifacts: {
      'linux-amd64-deb': { version: '4.4.1', algod_sha256: 'aa' },
      'darwin-arm64-archive': { version: '4.4.1', algod_sha256: 'aa' },
      'linux-arm64-deb': { version: '4.4.1', algod_sha256: 'bb' },
    },
  }
  const bytes = new TextEncoder().encode(JSON.stringify(m))
  expect(summarise(bytes, 'aa')).toEqual({
    state: 'ok',
    version: '4.4.1',
    platforms: ['darwin-arm64-archive', 'linux-amd64-deb'],
  })
  expect(summarise(new TextEncoder().encode('{"schema":2}')).state).toBe('error')
})

test('manifests from the mirror are used only when their bytes hash to the recorded digest', async () => {
  const bytes = new TextEncoder().encode(
    '{"schema":1,"artifacts":{"linux-amd64-deb":{"version":"4.4.1","algod_sha256":"aa"}}}\n',
  )
  const good = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
  const bad = 'ff'.repeat(32)
  manifests.set(good, bytes)
  manifests.set(bad, bytes)
  expect(await readManifest(good, 'aa')).toEqual({ state: 'ok', version: '4.4.1', platforms: ['linux-amd64-deb'] })
  expect(await readManifest(bad, 'aa')).toEqual({ state: 'mismatch' })
  expect(await readManifest('ee'.repeat(32))).toEqual({ state: 'absent' })
})

test('state: approve and "-" reject ballots, hold pointers and automated attesters', () => {
  const hash = new Uint8Array(32).fill(0x11)
  const target = new Uint8Array(32).fill(0xaa)
  const pointer = new Uint8Array(40)
  pointer.set(target)
  new DataView(pointer.buffer).setBigUint64(32, 90_000n)
  const seat1 = new Uint8Array(32).fill(2)
  const s = decodeGlobal(
    syntheticState([
      { key: seatKey('v', 0), bytes: hash },
      { key: seatKey('v', 1), bytes: Uint8Array.from([0x2d, ...hash]) },
      { key: seatKey('u', 0), bytes: new Uint8Array(32).fill(9) },
      { key: seatKey('u', 3), bytes: new Uint8Array(32).fill(8) },
      { key: Uint8Array.from([0x68, ...seat1]), bytes: pointer },
    ]),
  )
  expect(s.seats).toHaveLength(3)
  expect(s.ballots.map(ballot)).toEqual([
    { kind: 'approve', hash: hex(hash) },
    { kind: 'reject', hash: hex(hash) },
    null,
  ])
  expect(s.autoAttesters).toHaveLength(2)
  expect(s.holds.get(s.seats[1] as string)).toEqual({ target, until: 90_000n })
  // Both ballots stand on the same release: one approval, one reject (ignored at 3 seats).
  expect(tally(s.ballots.map(ballot), hex(hash))).toMatchObject({ approvals: [0], rejects: [1], needed: 2 })
})

// Gates without release proposals (this one runs 0.5.2) group by the version their hash-checked manifest names, and
// say so. The live gate has no release votes yet: synthetic approvals and a removal (methods and events every program
// has, encoded with the staged release's ABI) are added to its recorded history.
test('old gate: versions fall back to the manifest, unnamed digests to "Unknown version"', async () => {
  const { event, call, ballot: approve } = calls(old052 as unknown as Parameters<typeof calls>[0])
  const recorded = await new TimeTravelSource(781261064).history()
  const empty = byVersion(derive(recorded, oldAbi()), await readBoxes(781261064), new Map(), {
    ballots: [null, null, null],
    sequence: 1n,
    round: 70064878,
  })
  expect(empty.versions).toEqual([])
  expect(empty.other.map((i) => i.kind)).toEqual(['create'])

  const seat = (n: number) => decodeGlobal(gate.params as Parameters<typeof decodeGlobal>[0]).seats[n] as string
  const d = (n: number) => new Uint8Array(32).fill(n)
  const [t1, m1, t2, m2] = [d(1), d(2), d(3), d(4)]
  const a1 = approve('approveRelease', 1n, t1, m1)
  const a2 = approve('approveRelease', 2n, t2, m2)
  const r1 = approve('removeRelease', 3n, t1)
  const synthetic = [
    call(seat(0), 'approveRelease', [1n, t1, m1], [event('Vote', [1n, 0n, a1])], 70_100_000),
    call(
      seat(1),
      'approveRelease',
      [1n, t1, m1],
      [event('Vote', [1n, 1n, a1]), event('ReleaseApproved', [1n, t1, m1])],
      70_100_001,
    ),
    call(seat(0), 'approveRelease', [2n, t2, m2], [event('Vote', [2n, 0n, a2])], 70_100_002),
    call(
      seat(1),
      'approveRelease',
      [2n, t2, m2],
      [event('Vote', [2n, 1n, a2]), event('ReleaseApproved', [2n, t2, m2])],
      70_100_003,
    ),
    call(seat(0), 'removeRelease', [3n, t1], [event('Vote', [3n, 0n, r1])], 70_100_004),
    call(
      seat(1),
      'removeRelease',
      [3n, t1],
      [event('Vote', [3n, 1n, r1]), event('ReleaseRemoved', [3n, t1])],
      70_100_005,
    ),
  ]
  const model = derive([...recorded, ...synthetic], oldAbi())
  const boxes = {
    ...(await readBoxes(781261064)),
    releases: [decodeReleaseBox(Uint8Array.from([0x74, ...t2]), Uint8Array.from([...d(9), ...m2]))].filter(
      (r) => r !== null,
    ),
  }
  // Only m1's manifest is on the mirror.
  const labels = new Map([[hex(m1), { state: 'ok' as const, version: '4.4.1', platforms: ['linux-amd64-deb'] }]])
  const { versions, other } = byVersion(model, boxes, labels, {
    ballots: [null, null, null],
    sequence: 4n,
    round: 70_100_006,
  })
  expect(versions.map((g) => [g.version, g.source, g.open])).toEqual([
    ['4.4.1', 'manifest', false],
    [null, null, false],
  ])
  expect(versions[0]?.digests.map((x) => x.state)).toEqual(['removed'])
  expect(versions[0]?.items.map((i) => i.kind)).toEqual(['decision', 'vote', 'vote', 'decision', 'vote', 'vote'])
  expect(versions[1]?.digests.map((x) => [x.target, x.state])).toEqual([[hex(t2), 'approved']])
  expect(other.map((i) => i.kind)).toEqual(['create'])
})
