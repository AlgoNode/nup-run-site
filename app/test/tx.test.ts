// The shared transaction layer against the live testnet gate: a seat's withdrawVote simulates with an empty
// signature (no keys needed), the unsigned file round-trips, and unknown methods are refused.
import { expect, test } from 'bun:test'
import algosdk from 'algosdk'
import { call, exportUnsigned, method, simulate, suggested } from '../src/tx'

const seat0 = 'COOP4HTKFJZCEZBDXCTCQBVIGOQXLBPNMBASVT3MYUCSDRZVYRVHFR6P2E'
const live = process.env.NUP_LIVE === '1'

test('methods come from the release ARC-56', () => {
  expect(method('approveRelease')?.getSignature()).toBe('approveRelease(uint64,byte[32],byte[32])void')
  expect(method('noSuchMethod')).toBeNull()
})

test('unsigned file is goal format: concatenated SignedTxn maps without a signature', async () => {
  const sp = {
    fee: 0n,
    minFee: 1000n,
    firstValid: 1n,
    lastValid: 1000n,
    genesisID: 'testnet-v1.0',
    genesisHash: new Uint8Array(32),
    flatFee: true,
  }
  const t = call({ method: 'withdrawVote', args: [1n], sender: seat0 }, sp)
  const file = exportUnsigned([t, t])
  const one = algosdk.decodeSignedTransaction(file.slice(0, file.length / 2))
  expect(one.txn.txID()).toBe(t.txID())
  expect(one.sig).toBeUndefined()
})

test.skipIf(!live)('a seat withdrawVote simulates on the testnet gate', async () => {
  const sp = await suggested()
  const r = await simulate([call({ method: 'withdrawVote', args: [1n], sender: seat0 }, sp)])
  expect(r.failure ?? '').not.toContain('signature')
})
