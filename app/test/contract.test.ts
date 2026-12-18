// What an ordinary visitor asked for: the current governance status and who governs, decoded from the live mainnet
// gate's state (snapshot taken 2026-12-18 from mainnet-api.4160.nodely.dev/v2/applications/3814814814 at round
// 68,009,221, after its setup call: NodeUp 0.5.14 format 5 program on a pre-minted app ID, no votes yet).
import { expect, test } from 'bun:test'
import { address, b64 } from '../src/chain'
import { decodeGlobal, detectProgram, guardian, num } from '../src/contract'
import gate from './fixtures/mainnet-gate-3814814814.json'

const params = gate.params as Parameters<typeof decodeGlobal>[0]

test('who governs: the five admin seats and the guardian', () => {
  const s = decodeGlobal(params)
  expect(s.seats).toEqual([
    'HEHACPBR64ZWDSQ2WJKJEVNHOLRGDPNUZPZ5KXJRGGL7C4OVDIYJ7MLSJ4',
    '2ZIW5AAQLU33QXLJZYRMMFPQPWBYGASPOWKDDW7REOZYTYKUQWGG4IPHCU',
    'J2AH2HV6WLVKJ4QNRSI3YNFCXV24TPXKXDK5XDEFHMVZ2BVL5BRGJ36KDU',
    'WEE5J5EVEY57XSXSNM4757VCHDLDIT2Y2KG3YUMCXJ5K6OORDWXR735IJY',
    'QOT67FBO3RWRMKUDPSLPSLMKMW3NTW2FMKZGKJJKM6ZH3O47S3EDERMZLU',
  ])
  expect(guardian(s)).toBe('SGF56YJMNS27CXOK5F6WGMPSWCHCVHFD7C423FTXKE6UBXSPTRAJZQFNN4')
  // No seat has voted yet.
  expect(s.ballots).toEqual([null, null, null, null, null])
})

test('current status: open gate, sequence and policy', () => {
  const s = decodeGlobal(params)
  expect(num(s, 'cycle')).toBe(0n)
  expect(num(s, 'sequence')).toBe(1n)
  expect(num(s, 'ordinaryLimit')).toBe(15n)
  expect(num(s, 'priorityLimit')).toBe(20n)
  expect(num(s, 'smallThreshold')).toBe(10_000n)
  expect(num(s, 'growthReserveBps')).toBe(500n)
  expect(num(s, 'holdRounds')).toBe(30_900n)
})

test('release tiers: format, upgrade wait, epoch, early threshold, attester generation, no pending upgrade', () => {
  const s = decodeGlobal(params)
  expect(num(s, 'format')).toBe(5n)
  expect(num(s, 'wait')).toBe(900n)
  expect(num(s, 'epoch')).toBe(0n)
  expect(num(s, 'renounced')).toBe(0n)
  expect(num(s, 'early')).toBe(0n)
  expect(num(s, 'attesters')).toBe(0n)
  expect(s.upgrades).toEqual([null, null, null])
})

test('the gate runs the program NodeUp pins', async () => {
  // lib/contract-pins.json approval-program of NodeUp 0.5.14.
  expect(await detectProgram(params)).toEqual({
    kind: 'current',
    hash: 'd0f94056b309b26f91d3bb2b3dff1cc3e85784b0e056ab8732a36de4809c3c89',
  })
})

test('address encoding matches the Algorand checksum', () => {
  const zero = new Uint8Array(32)
  expect(address(zero)).toBe('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ')
  expect(b64('AAE=')).toEqual(new Uint8Array([0, 1]))
})

test('release proposal box: p ‖ manifest ‖ flags, version, digests and masks; deposit as GOVERNANCE.md lists it', async () => {
  const { concat, itob, utf8 } = await import('../src/chain')
  const { decodeProposal, proposalDeposit, proposalKey } = await import('../src/contract')
  const manifest = new Uint8Array(32).fill(7)
  const d = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)]
  const masks = [itob(0x55), itob(0x2a)]
  const key = proposalKey(manifest, 3)
  expect(key.length).toBe(34)
  expect(key[33]).toBe(3)
  const p = decodeProposal(key, concat([itob(5), itob(1), itob(1), ...d, ...masks]))
  expect(p).toEqual({ manifest, flags: 3, version: '5.1.1', digests: d, masks: [0x55n, 0x2an] })
  // A value without masks is not a release-tiers proposal of 2 digests (24 + 40n bytes).
  expect(decodeProposal(key, concat([itob(5), itob(1), itob(1), ...d]))).toBeNull()
  expect(decodeProposal(key, concat([itob(5), itob(1), itob(1)]))).toBeNull()
  expect(
    decodeProposal(
      concat([utf8('t'), manifest, Uint8Array.of(3)]),
      concat([itob(5), itob(1), itob(1), ...d, ...masks]),
    ),
  ).toBeNull()
  // A program before release tiers: p ‖ manifest, version ‖ digests, no flags or masks.
  expect(decodeProposal(concat([utf8('p'), manifest]), concat([itob(5), itob(1), itob(1), ...d]))).toEqual({
    manifest,
    flags: null,
    version: '5.1.1',
    digests: d,
    masks: [],
  })
  // GOVERNANCE.md "Propose a release": 41,700 / 57,700 / 89,700 / 153,700; binary-only with no early records yet
  // 74,600 / 123,500 / 221,300 / 416,900.
  expect([1, 2, 4, 8].map((n) => proposalDeposit(n))).toEqual([41_700, 57_700, 89_700, 153_700])
  expect([1, 2, 4, 8].map((n) => proposalDeposit(n, n))).toEqual([74_600, 123_500, 221_300, 416_900])
})

test('release box (97 bytes), early record (43 bytes) and the early state the gate derives', async () => {
  const { concat, itob, utf8 } = await import('../src/chain')
  const { decodeEarly, decodeReleaseBox, earlyKey, earlyState, releaseKey } = await import('../src/contract')
  const target = new Uint8Array(32).fill(9)
  const txid = new Uint8Array(32).fill(4)
  const manifest = new Uint8Array(32).fill(5)
  const r = decodeReleaseBox(
    releaseKey(target),
    concat([txid, manifest, Uint8Array.of(5), itob(5), itob(1), itob(2), itob(0x4000)]),
  )
  expect(r).toMatchObject({ manifest, flags: 5, version: '5.1.2', mask: 0x4000n })
  expect(decodeReleaseBox(releaseKey(target), concat([txid, manifest]))).toMatchObject({ flags: null, version: null })
  expect(decodeReleaseBox(releaseKey(target), concat([txid, manifest, Uint8Array.of(1)]))).toBeNull()
  // manifest | flags | vouch bits (slots 0 and 2) | marks | generation
  const record = (bits: number, marks: number, gen: number) =>
    decodeEarly(earlyKey(target), concat([manifest, Uint8Array.of(3, bits, marks), itob(gen)]))
  expect(record(0b101, 0, 4)).toMatchObject({
    flags: 3,
    vouches: [0, 2],
    blocked: false,
    binaryOnly: false,
    generation: 4n,
  })
  expect(record(0, 3, 0)).toMatchObject({ blocked: true, binaryOnly: true })
  expect(decodeEarly(concat([utf8('t'), target]), new Uint8Array(43))).toBeNull()
  expect(earlyState(record(0b101, 0, 4), 2n, 4n)).toEqual({ kind: 'open', vouches: 2, needed: 2 })
  expect(earlyState(record(0b101, 0, 4), 3n, 4n)).toMatchObject({ kind: 'closed', reason: 'too few vouches' })
  expect(earlyState(record(0b101, 0, 3), 1n, 4n)).toMatchObject({ kind: 'closed', reason: 'new attester set' })
  expect(earlyState(record(0b101, 0, 4), 0n, 4n)).toMatchObject({ kind: 'closed', reason: 'the early path is off' })
  expect(earlyState(record(1, 1, 4), 1n, 4n)).toEqual({ kind: 'blocked', binaryOnly: false })
  expect(earlyState(null, 1n, 4n)).toEqual({ kind: 'none' })
})

test('a pending upgrade decision (upg0, 116 bytes) decodes from global state', async () => {
  const { concat, itob, toB64, utf8 } = await import('../src/chain')
  const value = concat([
    new Uint8Array(32).fill(1),
    new Uint8Array(32).fill(2),
    new Uint8Array(32).fill(3),
    Uint8Array.of(3, 17, 44, 3),
    itob(1_800_000_000),
    itob(0),
  ])
  const s = decodeGlobal({
    ...params,
    'global-state': [
      ...(params['global-state'] ?? []),
      { key: toB64(utf8('upg0')), value: { type: 1, bytes: toB64(value), uint: 0 } },
    ],
  })
  expect(s.upgrades[0]).toMatchObject({
    target: 0,
    pages: 3,
    uints: 17,
    slices: 44,
    format: 3,
    ready: 1_800_000_000n,
    epoch: 0n,
  })
  expect(s.upgrades.slice(1)).toEqual([null, null])
})
