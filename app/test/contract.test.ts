// What an ordinary visitor asked for: the current governance status and who governs, decoded from the live testnet
// gate's state (snapshot taken 2026-12-10 from testnet-api.4160.nodely.dev/v2/applications/781261064).
import { expect, test } from 'bun:test'
import { address, b64 } from '../src/chain'
import { decodeGlobal, detectProgram, guardian, num } from '../src/contract'
import gate from './fixtures/testnet-gate-781261064.json'

const params = gate.params as Parameters<typeof decodeGlobal>[0]

test('who governs: the three admin seats and the guardian', () => {
  const s = decodeGlobal(params)
  expect(s.seats).toEqual([
    'COOP4HTKFJZCEZBDXCTCQBVIGOQXLBPNMBASVT3MYUCSDRZVYRVHFR6P2E',
    'AQ2WH4DQDAZBRHXBCSLLWJ6E6B2PEP3QKDPT3ZWKOWMWBVX7N5BEVB3FIM',
    'D6IGPQYOQQP2BVKNTZUPLUIH7KW2ZT6A6LJKCNTGIUC6TCDIFWAJR3ZP3E',
  ])
  expect(guardian(s)).toBe('COOP4HTKFJZCEZBDXCTCQBVIGOQXLBPNMBASVT3MYUCSDRZVYRVHFR6P2E')
  expect(s.ballots).toEqual([null, null, null])
})

test('current status: open gate, sequence and policy', () => {
  const s = decodeGlobal(params)
  expect(num(s, 'cycle')).toBe(0n)
  expect(num(s, 'sequence')).toBe(1n)
  expect(num(s, 'ordinaryLimit')).toBe(15n)
  expect(num(s, 'priorityLimit')).toBe(20n)
  expect(num(s, 'smallThreshold')).toBe(10_000n)
  expect(num(s, 'growthReserveBps')).toBe(500n)
})

test('the gate runs the program NodeUp pins', async () => {
  expect(await detectProgram(params)).toEqual({
    kind: 'current',
    hash: '675dc67be92dd264f8b60ed9d91e9ef6a0d5663a69c09b50156f489899e50e1d',
  })
})

test('address encoding matches the Algorand checksum', () => {
  const zero = new Uint8Array(32)
  expect(address(zero)).toBe('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ')
  expect(b64('AAE=')).toEqual(new Uint8Array([0, 1]))
})

test('release proposal box: version and digests, deposit as GOVERNANCE.md lists it', async () => {
  const { concat, itob, utf8 } = await import('../src/chain')
  const { decodeProposal, proposalDeposit, proposalKey } = await import('../src/contract')
  const manifest = new Uint8Array(32).fill(7)
  const d = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)]
  const p = decodeProposal(proposalKey(manifest), concat([itob(5), itob(1), itob(1), ...d]))
  expect(p?.version).toBe('5.1.1')
  expect(p?.digests).toEqual(d)
  expect(p?.manifest).toEqual(manifest)
  expect(decodeProposal(proposalKey(manifest), concat([itob(5), itob(1), itob(1)]))).toBeNull()
  expect(decodeProposal(concat([utf8('t'), manifest]), concat([itob(5), itob(1), itob(1), ...d]))).toBeNull()
  expect([1, 2, 4, 8].map(proposalDeposit)).toEqual([38_100, 50_900, 76_500, 127_700])
})
