// Delegation against the CLI: the release's v0.5.0 request (version 1) and version-2 grant and revocation requests
// written by the release's own prepare_delegation (scripts in the lane notes) reproduce byte for byte: file, escrow
// parameters, request payload and escrow address D. D is compiled by the live testnet algod (NUP_LIVE=1, as the app
// does) and, offline, rebuilt the way the registry rebuilds it (0d 80 70 ‖ params ‖ escrowBody from the release's
// registry.algo.ts, NUP_RELEASE=<release dir>).
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import algosdk from 'algosdk'
import { compileEscrow, paymentUri } from '../src/delegation/escrow'
import {
  candidate,
  type DelegationRequest,
  decodeGrant,
  fileName,
  hexOf,
  keyOf,
  nativeScope,
  params,
  parse,
  payload,
  quote,
  retiNode,
  serialize,
} from '../src/delegation/request'
import { concat, itob } from '../src/tx'

const fixture = async (p: string) => Bun.file(join(import.meta.dir, p)).text()
const live = process.env.NUP_LIVE === '1'
const release = process.env.NUP_RELEASE
const vectors = [
  'release/v050-delegation-request.json',
  'fixtures/delegation-v2-grant.json',
  'fixtures/delegation-v2-revoke.json',
]

test('request files round-trip byte for byte in the CLI format', async () => {
  for (const v of vectors) {
    const text = await fixture(v)
    expect(serialize(parse(text))).toBe(text)
  }
})

test('escrow parameters and payload follow compile_delegation', async () => {
  const v1 = parse(await fixture(vectors[0] as string))
  expect(payload(v1).length).toBe(65)
  expect(params(v1).length).toBe(112)
  const v2 = parse(await fixture(vectors[1] as string))
  expect(payload(v2).length).toBe(73)
  expect(hexOf(payload(v2).slice(65))).toBe(hexOf(itob(v2.expiry)))
  // Last settlement round: expiry for version 1, settle_by for version 2.
  expect(hexOf(params(v1).slice(72, 80))).toBe(hexOf(itob(v1.expiry)))
  expect(hexOf(params(v2).slice(72, 80))).toBe(hexOf(itob(v2.settle_by as number)))
  expect(quote(0, 1000)).toBe(3281300)
  expect(quote(1, 1000)).toBe(131700)
})

test.skipIf(!release)('escrow address offline: the registry reconstruction of every vector', async () => {
  const src = await Bun.file(join(release as string, 'contract/delegation/registry.algo.ts')).text()
  const body = algosdk.hexToBytes((src.match(/escrowBody = Bytes\.fromHex\('([0-9a-f]+)'\)/) as string[])[1] as string)
  for (const v of vectors) {
    const r = parse(await fixture(v))
    const program = concat([Uint8Array.of(0x0d, 0x80, 0x70), params(r), body])
    expect(new algosdk.LogicSigAccount(program).address().toString()).toBe(r.escrow as string)
  }
})

test.skipIf(!live)('escrow address live: algod compiles the release template to the CLI escrow', async () => {
  const algod = new algosdk.Algodv2('', 'https://testnet-api.4160.nodely.dev', '')
  const teal = await Bun.file(join(import.meta.dir, '../src/generated/escrow.teal')).text()
  for (const v of vectors) {
    const r = parse(await fixture(v))
    expect((await compileEscrow(algod, teal, r))?.address).toBe(r.escrow as string)
  }
})

test('refuses tampered requests', async () => {
  const text = await fixture(vectors[1] as string)
  const r = JSON.parse(text) as DelegationRequest
  expect(() => parse(JSON.stringify({ ...r, amount: r.amount + 1 }))).toThrow('amount')
  expect(() => parse(JSON.stringify({ ...r, settle_by: r.start + 1201 }))).toThrow('settle_by')
  expect(() => parse(JSON.stringify({ ...r, kind: 1 }))).toThrow('revocation')
  expect(() => parse(JSON.stringify({ ...r, owner: r.owner.replace(/.$/, 'A') }))).toThrow('address')
  const v1 = JSON.parse(await fixture(vectors[0] as string))
  expect(() => parse(JSON.stringify({ ...v1, settle_by: v1.expiry }))).toThrow('version 1')
})

test('a fresh request matches the CLI candidate shape and file name', async () => {
  const g = parse(await fixture(vectors[1] as string))
  const r = candidate({ ...g, minFee: 1000, version: 2 }, algosdk.hexToBytes(g.nonce))
  expect(serialize({ ...r, escrow: g.escrow })).toBe(await fixture(vectors[1] as string))
  expect(fileName(r)).toMatch(/^delegation-[0-9a-f]{64}\.json$/)
  const rv = parse(await fixture(vectors[2] as string))
  expect(rv.scope).toBe(hexOf(keyOf(g.escrow as string)))
  expect(fileName(rv)).toBe(`revoke-${rv.scope}.json`)
  expect(paymentUri({ ...g, escrow: g.escrow as string })).toBe(`perawallet://${g.escrow}?amount=3281300`)
})

test('scope: Réti vector from the release, native per tests/delegation-registry.sh', async () => {
  const f = JSON.parse(await fixture('release/reti-enrollment-scope.json'))
  // Validator 1 record: id ‖ owner ‖ manager ‖ node slots (node 2 holds pools 100 and 101), as enrollment-scope.sh.
  const slots = concat([itob(100), itob(101), itob(0)])
  const record = concat([itob(1), keyOf(f.owner), keyOf(f.manager), new Uint8Array(24), slots, new Uint8Array(144)])
  const node = retiNode(9, 1, 2, record)
  expect(node.scope).toBe(f.scope)
  expect(node.owner).toBe(f.owner)
  expect(node.pools).toEqual([100, 101])
  expect(() => retiNode(9, 1, 1, record)).toThrow('no pools')
  const a = 'CIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJOAFZZXQ'
  const b = 'GQ2DINBUGQ2DINBUGQ2DINBUGQ2DINBUGQ2DINBUGQ2DINBUGQ2EJI4YQE'
  expect(nativeScope(781261064, [b, a])).toBe('3451f5f46521e8584319be123220e8aa2005d07c363299dba12ff0983aaf00e1')
})

test('grant record decodes A, B, scope, expiry and status', async () => {
  const g = parse(await fixture(vectors[1] as string))
  const v = concat([keyOf(g.owner), keyOf(g.delegate), algosdk.hexToBytes(g.scope), itob(g.expiry), Uint8Array.of(1)])
  expect(decodeGrant(v)).toEqual({
    owner: g.owner,
    delegate: g.delegate,
    scope: g.scope,
    expiry: g.expiry,
    active: true,
  })
  expect(() => decodeGrant(v.slice(1))).toThrow()
})
