// Release proposals (PR2): the version and digests a manifest proposes, as GOVERNANCE.md "Propose a release" derives
// them with jq, and the groups the app builds against tests/governance.sh (propose_group, method_refs). The group tests
// need the next contract's ARC-56 in src/generated (staged with scripts/contract-inputs.ts from NUP_DEV_RELEASE) and
// answer algod from a stub, so nothing leaves the process.
import { afterAll, expect, test } from 'bun:test'
import { sha512_256 } from '@noble/hashes/sha2.js'
import algosdk from 'algosdk'
import { concat, hex, itob, sha256, toB64, utf8 } from '../src/chain'
import { hasMethod, holdKey, proposalDeposit, proposalKey, releaseKey } from '../src/contract'
import { build, review } from '../src/gov/build'
import { manifestProposal, proposeArgs } from '../src/gov/propose'
import { appAddress } from '../src/tx'
import { syntheticState } from './state'

const d = (n: number) => new Uint8Array(32).fill(n)
const manifestBytes = (artifacts: Record<string, { version: string; algod_sha256: string }>) =>
  utf8(JSON.stringify({ schema: 1, artifacts }))
const entry = (version: string, n: number) => ({ version, channel: 'stable', algod_sha256: hex(d(n)) })

test('a manifest proposes its one version and its distinct algod digests in hex order, with their platforms', async () => {
  const bytes = manifestBytes({
    'linux-amd64-deb': entry('4.5.1', 0xbb),
    'linux-amd64-rpm': entry('4.5.1', 0xbb),
    'darwin-arm64-brew': entry('4.5.1', 0xaa),
  })
  const p = await manifestProposal(bytes, await sha256(bytes))
  expect(p.version).toBe('4.5.1')
  expect(p.parts).toEqual([4n, 5n, 1n])
  expect(p.digests.map((x) => [hex(x.digest), x.platforms])).toEqual([
    [hex(d(0xaa)), ['darwin-arm64-brew']],
    [hex(d(0xbb)), ['linux-amd64-deb', 'linux-amd64-rpm']],
  ])
  // proposeRelease(major, minor, patch, manifest, digests): the digests joined in that order.
  expect(proposeArgs(p)).toEqual([4n, 5n, 1n, await sha256(bytes), concat([d(0xaa), d(0xbb)])])
})

test('a manifest is refused for mixed versions, wrong bytes, a version the node reads differently, or 9 digests', async () => {
  const mixed = manifestBytes({ a: entry('4.5.1', 1), b: entry('4.5.2', 2) })
  await expect(manifestProposal(mixed, await sha256(mixed))).rejects.toThrow('mixed versions')
  await expect(manifestProposal(mixed, d(0))).rejects.toThrow('manifest digest mismatch')
  const padded = manifestBytes({ a: entry('4.05.1', 1) })
  await expect(manifestProposal(padded, await sha256(padded))).rejects.toThrow('not major.minor.patch')
  const nine = manifestBytes(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, entry('1.0.0', i)])))
  await expect(manifestProposal(nine, await sha256(nine))).rejects.toThrow('expected 1 to 8 digests')
})

test('proposal deposits match the GOVERNANCE.md table', () => {
  expect([1, 2, 4, 8].map(proposalDeposit)).toEqual([38_100, 50_900, 76_500, 127_700])
})

// ---- groups, against an algod stub ----
const dev = !!process.env.NUP_DEV_RELEASE && hasMethod('proposeRelease')
const t = dev ? test : test.skip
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
    if (/^\/v2\/applications\/\d+$/.test(path)) return json({ id: 781261064, params: syntheticState() })
    return json({ message: `unstubbed ${path}` }, 500)
  }) as typeof fetch
}
const boxNames = (txn: algosdk.Transaction | undefined) => txn?.applicationCall?.boxes.map((b) => hex(b.name)) ?? []

t('propose: deposit payment to the gate account, then proposeRelease with p‖manifest (propose_group)', async () => {
  stub()
  boxes.clear()
  const manifest = d(0x4d)
  const digests = concat([d(0xaa), d(0xbb)])
  const r = await build({ method: 'proposeRelease', args: [5n, 3n, 0n, manifest, digests] }, seat)
  expect(r.refusal).toBeUndefined()
  const [pay, call] = r.txns
  expect(pay?.payment?.receiver.toString()).toBe(appAddress())
  expect(pay?.sender.toString()).toBe(seat)
  expect(pay?.payment?.amount).toBe(50_900n)
  expect(pay?.group && call?.group && hex(pay.group) === hex(call.group)).toBe(true)
  // goal app method --method 'proposeRelease(uint64,uint64,uint64,byte[32],byte[])void' --arg 5 --arg 3 --arg 0 ...
  const selector = sha512_256(utf8('proposeRelease(uint64,uint64,uint64,byte[32],byte[])void')).slice(0, 4)
  expect(call?.applicationCall?.appArgs.map(hex)).toEqual(
    [selector, itob(5), itob(3), itob(0), manifest, concat([Uint8Array.from([0, 64]), digests])].map(hex),
  )
  expect(boxNames(call)).toEqual([hex(proposalKey(manifest))])
  expect(call?.fee).toBe(20_000n)
  // A manifest proposed before is refused before simulating, with the contract's words.
  boxes.set(toB64(proposalKey(manifest)), concat([itob(5), itob(3), itob(0), digests]))
  await expect(review({ method: 'proposeRelease', args: [5n, 3n, 0n, manifest, digests] }, seat)).rejects.toThrow(
    'manifest already proposed (version 5.3.0)',
  )
})

t(
  'approve references t, H and p (method_refs) and is refused before simulate unless the proposal lists it',
  async () => {
    stub()
    boxes.clear()
    const [target, other, manifest] = [d(0xaa), d(0xbb), d(0x4d)]
    const a = { method: 'approveRelease', args: [target, manifest] }
    const none = await build(a, seat)
    expect(none.refusal).toContain('release not proposed')
    expect(none.blocking).toBe(true)
    expect(boxNames(none.txns[0])).toEqual([releaseKey(target), holdKey(target), proposalKey(manifest)].map(hex))
    await expect(review(a, seat)).rejects.toThrow('release not proposed')
    boxes.set(toB64(proposalKey(manifest)), concat([itob(5), itob(3), itob(0), other]))
    expect((await build(a, seat)).refusal).toContain('does not list this digest')
    boxes.set(toB64(proposalKey(manifest)), concat([itob(5), itob(3), itob(0), target, other]))
    boxes.set(toB64(releaseKey(other)), concat([d(9), manifest]))
    const ok = await build(a, seat)
    expect(ok.refusal).toBeUndefined()
    expect(ok.summary.find(([k]) => k === 'Release proposal')?.[1]).toBe(
      'version 5.3.0 · one vote approves one binary · 1 of 2 digests approved, 1 open',
    )
    // reject and hold do not read the proposal (tests/governance.sh method_refs).
    expect(boxNames((await build({ method: 'reject', args: [target, manifest] }, seat)).txns[0])).toEqual([
      hex(holdKey(target)),
    ])
  },
)
