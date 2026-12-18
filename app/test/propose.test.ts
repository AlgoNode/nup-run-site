// Release bundles (nodeup/B090): the version, digests and platform masks a manifest proposes, as GOVERNANCE.md
// "Propose a release" derives them with jq and release-version.sh writes them, and the groups the app builds for
// proposeRelease and approveRelease on the release-tiers gate (NodeUp 0.5.8). The groups answer algod from a stub, so
// nothing leaves the process.
import { afterAll, expect, test } from 'bun:test'
import { sha512_256 } from '@noble/hashes/sha2.js'
import algosdk from 'algosdk'
import { concat, hex, itob, sha256, toB64, utf8 } from '../src/chain'
import { earlyKey, hasMethod, holdKey, proposalDeposit, proposalKey, releaseKey } from '../src/contract'
import { build, review } from '../src/gov/build'
import { bundleAction, bundleFlags, bundleRefusal, localManifest } from '../src/gov/bundle'
import { manifestProposal, platformMask, proposeArgs } from '../src/gov/propose'
import { appAddress } from '../src/tx'
import { syntheticState } from './state'

const d = (n: number) => new Uint8Array(32).fill(n)
const manifestBytes = (artifacts: Record<string, { version: string; algod_sha256: string }>) =>
  utf8(JSON.stringify({ schema: 1, artifacts }))
const entry = (version: string, n: number) => ({ version, channel: 'stable', algod_sha256: hex(d(n)) })

test('a manifest proposes its one version, its distinct algod digests in hex order, their platforms and masks', async () => {
  const bytes = manifestBytes({
    'linux-amd64-deb': entry('4.5.1', 0xbb),
    'linux-amd64-rpm': entry('4.5.1', 0xbb),
    'darwin-arm64-brew': entry('4.5.1', 0xaa),
  })
  const p = await manifestProposal(bytes, await sha256(bytes))
  expect(p.version).toBe('4.5.1')
  expect(p.parts).toEqual([4n, 5n, 1n])
  // platform_index: linux-amd64-deb 0, linux-amd64-rpm 2, darwin-arm64-brew 13.
  expect(p.digests.map((x) => [hex(x.digest), x.platforms, x.mask])).toEqual([
    [hex(d(0xaa)), ['darwin-arm64-brew'], 0x2000n],
    [hex(d(0xbb)), ['linux-amd64-deb', 'linux-amd64-rpm'], 0x5n],
  ])
  // proposeRelease(major, minor, patch, manifest, digests, flags, masks): digests and masks joined in that order.
  expect(proposeArgs(p, 3)).toEqual([
    4n,
    5n,
    1n,
    await sha256(bytes),
    concat([d(0xaa), d(0xbb)]),
    3,
    concat([itob(0x2000), itob(0x5)]),
  ])
})

test('masks equal the release-version.sh vector for 5.1.1 (12 keys, 3 digests, deposit 73,700)', async () => {
  // tests/release-version.sh: the algorand set without Homebrew; darwin is one universal binary.
  const keys = {
    17: ['linux-amd64-deb', 'linux-amd64-rpm', 'linux-amd64-archive', 'linux-amd64-func'],
    34: ['linux-arm64-deb', 'linux-arm64-rpm', 'linux-arm64-archive', 'linux-arm64-func'],
    51: ['darwin-amd64-archive', 'darwin-arm64-archive', 'darwin-amd64-func', 'darwin-arm64-func'],
  }
  const bytes = manifestBytes(
    Object.fromEntries(Object.entries(keys).flatMap(([n, ks]) => ks.map((k) => [k, entry('5.1.1', Number(n))]))),
  )
  const p = await localManifest(bytes)
  expect(hex(p.manifest)).toBe(hex(await sha256(bytes)))
  // jq: group_by(.value.algod_sha256)[] | map(pow(2; platform_index[.key])) | add, printed %016x.
  expect(p.digests.map((x) => x.mask.toString(16).padStart(16, '0'))).toEqual([
    '0000000000000055',
    '00000000000000aa',
    '0000000000000f00',
  ])
  expect(proposalDeposit(p.digests.length)).toBe(73_700)
  expect(() => platformMask(['solaris-sparc-pkg'])).toThrow('no platform_index for solaris-sparc-pkg')
  const odd = manifestBytes({ 'solaris-sparc-pkg': entry('5.1.1', 1) })
  await expect(localManifest(odd)).rejects.toThrow('no platform_index')
})

test('a manifest is refused for mixed versions, wrong bytes, a version the node reads differently, or 9 digests', async () => {
  const mixed = manifestBytes({ 'linux-amd64-deb': entry('4.5.1', 1), 'linux-arm64-deb': entry('4.5.2', 2) })
  await expect(manifestProposal(mixed, await sha256(mixed))).rejects.toThrow('mixed versions')
  await expect(manifestProposal(mixed, d(0))).rejects.toThrow('manifest digest mismatch')
  const padded = manifestBytes({ 'linux-amd64-deb': entry('4.05.1', 1) })
  await expect(manifestProposal(padded, await sha256(padded))).rejects.toThrow('not major.minor.patch')
  const nine = manifestBytes(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, entry('1.0.0', i)])))
  await expect(manifestProposal(nine, await sha256(nine))).rejects.toThrow('expected 1 to 8 digests')
})

test('flags: binary-only turns critical on; the gate refuses 4 and 6, binary-only from an attester, a repeat', () => {
  expect(bundleFlags({ critical: false, consensus: false, binaryOnly: false })).toBe(0)
  expect(bundleFlags({ critical: true, consensus: true, binaryOnly: false })).toBe(3)
  expect(bundleFlags({ critical: false, consensus: false, binaryOnly: true })).toBe(5)
  expect(bundleFlags({ critical: false, consensus: true, binaryOnly: true })).toBe(7)
  expect(bundleRefusal(4, true, [])).toBe('invalid release flags')
  expect(bundleRefusal(5, false, [])).toBe('binary-only needs a critical flag and an admin seat')
  const existing = [{ manifest: d(1), flags: 2, version: '1.0.0', digests: [d(2)], masks: [1n] }]
  expect(bundleRefusal(2, true, existing)).toContain('already proposed with these flags')
  expect(bundleRefusal(3, true, existing)).toBeNull()
})

test('proposal deposits match the GOVERNANCE.md table', () => {
  expect([1, 2, 4, 8].map((n) => proposalDeposit(n))).toEqual([41_700, 57_700, 89_700, 153_700])
})

// ---- groups, against an algod stub ----
const t = hasMethod('proposeRelease') ? test : test.skip
const seat = algosdk.encodeAddress(d(1))
const boxes = new Map<string, Uint8Array>()
const realFetch = globalThis.fetch
afterAll(() => {
  globalThis.fetch = realFetch
})
function stub() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const json = (v: unknown, status = 200) =>
      new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
    const path = url.pathname
    if (path === '/v2/status') return json({ 'last-round': 100 })
    if (path === '/v2/transactions/params')
      return json({
        'consensus-version': 'future',
        fee: 0,
        'genesis-hash': toB64(d(7)),
        'genesis-id': 'testnet-v1.0',
        'last-round': 100,
        'min-fee': 1000,
      })
    if (path.endsWith('/boxes')) return json({ boxes: [...boxes.keys()].map((name) => ({ name })) })
    if (path.endsWith('/box')) {
      const name = (url.searchParams.get('name') ?? '').replace(/^b64:/, '')
      const value = boxes.get(name)
      return value ? json({ name, round: 100, value: toB64(value) }) : json({ message: 'box not found' }, 404)
    }
    if (/^\/v2\/applications\/\d+$/.test(path)) return json({ id: 781362887, params: syntheticState() })
    return json({ message: `unstubbed ${path}` }, 500)
  }) as typeof fetch
}
const boxNames = (txn: algosdk.Transaction | undefined) => txn?.applicationCall?.boxes.map((b) => hex(b.name)) ?? []
// Every governance call ends with one spare reference (install.sh): the read budget a gate above 8,192 bytes needs.
const budget = hex(utf8('install.sh'))

test('pause, a call that reads no box, still carries the budget reference a format 5 gate needs', async () => {
  stub()
  boxes.clear()
  const r = await build({ method: 'pause', args: [] }, seat)
  expect(boxNames(r.txns.at(-1))).toEqual([budget])
})

test('propose: deposit, then proposeRelease with p‖manifest‖flags, fee 2,000 (GOVERNANCE.md step 4)', async () => {
  stub()
  boxes.clear()
  const manifest = d(0x4d)
  const digests = concat([d(0xaa), d(0xbb)])
  const masks = concat([itob(1), itob(2)])
  const args = [5n, 3n, 0n, manifest, digests, 3, masks]
  const r = await build({ method: 'proposeRelease', args }, seat)
  expect(r.refusal).toBeUndefined()
  const [pay, call] = r.txns
  expect(pay?.payment?.receiver.toString()).toBe(appAddress())
  expect(pay?.sender.toString()).toBe(seat)
  expect(pay?.payment?.amount).toBe(57_700n)
  expect(pay?.group && call?.group && hex(pay.group) === hex(call.group)).toBe(true)
  // goal app method --method 'proposeRelease(uint64,uint64,uint64,byte[32],byte[],uint8,byte[])void' ...
  const selector = sha512_256(utf8('proposeRelease(uint64,uint64,uint64,byte[32],byte[],uint8,byte[])void')).slice(0, 4)
  // Dynamic arguments carry a 2-byte length prefix.
  expect(call?.applicationCall?.appArgs.map(hex)).toEqual(
    [
      selector,
      itob(5),
      itob(3),
      itob(0),
      manifest,
      concat([Uint8Array.from([0, 64]), digests]),
      Uint8Array.of(3),
      concat([Uint8Array.from([0, 16]), masks]),
    ].map(hex),
  )
  expect(boxNames(call)).toEqual([hex(proposalKey(manifest, 3)), budget])
  expect(call?.fee).toBe(2_000n)
  // The same manifest with these flags is refused before simulating; other flags make another bundle.
  boxes.set(toB64(proposalKey(manifest, 3)), concat([itob(5), itob(3), itob(0), digests, masks]))
  await expect(review({ method: 'proposeRelease', args }, seat)).rejects.toThrow(
    'manifest already proposed with these flags',
  )
  expect(
    (await build({ method: 'proposeRelease', args: [5n, 3n, 0n, manifest, digests, 1, masks] }, seat)).refusal,
  ).toBeUndefined()
})

t('binary-only: early records referenced, 32,900 for each new one, access list; refused from an attester', async () => {
  stub()
  boxes.clear()
  const manifest = d(0x4e)
  const digests = concat([d(0xaa), d(0xbb)])
  const masks = concat([itob(1), itob(2)])
  boxes.set(toB64(earlyKey(d(0xbb))), new Uint8Array(43))
  const r = await build({ method: 'proposeRelease', args: [5n, 3n, 0n, manifest, digests, 5, masks] }, seat)
  expect(r.refusal).toBeUndefined()
  const [pay, call] = r.txns
  expect(pay?.payment?.amount).toBe(BigInt(proposalDeposit(2, 1)))
  expect(boxNames(call)).toEqual([...[proposalKey(manifest, 5), earlyKey(d(0xaa)), earlyKey(d(0xbb))].map(hex), budget])
  const attester = algosdk.encodeAddress(d(9))
  const refused = await build({ method: 'proposeRelease', args: [5n, 3n, 0n, manifest, digests, 5, masks] }, attester)
  expect(refused.refusal).toBe('binary-only needs a critical flag and an admin seat')
})

t('the form action from a local file is the group the gate expects', async () => {
  stub()
  boxes.clear()
  const bytes = manifestBytes({ 'linux-amd64-deb': entry('5.1.1', 0x11), 'windows-amd64-func': entry('5.1.1', 0x12) })
  const m = await localManifest(bytes)
  const r = await build(bundleAction(m, 2), seat)
  const call = r.txns.at(-1)
  expect(boxNames(call)).toEqual([hex(proposalKey(await sha256(bytes), 2)), budget])
  expect(hex(call?.applicationCall?.appArgs[6] as Uint8Array)).toBe('02')
  expect(hex(call?.applicationCall?.appArgs[7] as Uint8Array)).toBe(
    hex(concat([Uint8Array.from([0, 16]), itob(1), itob(0x4000)])),
  )
})

t(
  'approve references t, H and p‖manifest‖flags and is refused before simulate unless that bundle lists it',
  async () => {
    stub()
    boxes.clear()
    const [target, other, manifest] = [d(0xaa), d(0xbb), d(0x4d)]
    const a = { method: 'approveRelease', args: [target, manifest, 1] }
    const none = await build(a, seat)
    expect(none.refusal).toContain('release not proposed')
    expect(none.blocking).toBe(true)
    expect(boxNames(none.txns[0])).toEqual([
      ...[releaseKey(target), holdKey(target), proposalKey(manifest, 1)].map(hex),
      budget,
    ])
    await expect(review(a, seat)).rejects.toThrow('release not proposed')
    // A bundle of the same manifest with other flags does not count.
    boxes.set(toB64(proposalKey(manifest, 0)), concat([itob(5), itob(3), itob(0), target, other, itob(1), itob(2)]))
    expect((await build(a, seat)).refusal).toContain('has no bundle with flags 1')
    boxes.set(toB64(proposalKey(manifest, 1)), concat([itob(5), itob(3), itob(0), other, itob(2)]))
    expect((await build(a, seat)).refusal).toContain('does not list this digest')
    boxes.set(toB64(proposalKey(manifest, 1)), concat([itob(5), itob(3), itob(0), target, other, itob(1), itob(2)]))
    boxes.set(toB64(releaseKey(other)), concat([d(9), manifest, Uint8Array.of(1), itob(5), itob(3), itob(0), itob(2)]))
    const ok = await build(a, seat)
    expect(ok.refusal).toBeUndefined()
    expect(ok.summary.find(([k]) => k === 'Release bundle')?.[1]).toBe(
      'version 5.3.0 · flags 1 (critical) · one vote approves one binary · 1 of 2 digests approved, 1 open',
    )
    // reject does not read the proposal; hold also references the early record and pays for a new one.
    expect(boxNames((await build({ method: 'reject', args: [target, manifest, 1] }, seat)).txns[0])).toEqual([
      hex(holdKey(target)),
      budget,
    ])
    const hold = await build({ method: 'hold', args: [target] }, seat)
    expect(boxNames(hold.txns.at(-1))).toEqual([...[holdKey(target), earlyKey(target)].map(hex), budget])
    expect(hold.txns[0]?.payment?.amount).toBe(BigInt(2500 + 400 * 73 + 32_900))
  },
)
