// The shared transaction layer against the live testnet gate: a seat's withdrawVote simulates with an empty
// signature (no keys needed), governance signing and export are refused, and unknown methods are refused.
import { expect, test } from 'bun:test'
import algosdk from 'algosdk'
import { setSession } from '../src/session'
import { call, exportUnsigned, method, signWithWallet, simulate, submit, suggested } from '../src/tx'

const seat0 = 'COOP4HTKFJZCEZBDXCTCQBVIGOQXLBPNMBASVT3MYUCSDRZVYRVHFR6P2E'
const live = process.env.NUP_LIVE === '1'

test('methods come from the release ARC-56', () => {
  expect(method('approveRelease')?.getSignature()).toBe('approveRelease(uint64,byte[32],byte[32],uint8)void')
  expect(method('noSuchMethod')).toBeNull()
})

test('governance cannot be exported, signed or broadcast', async () => {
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
  expect(() => exportUnsigned([t])).toThrow('read-only')
  await expect(signWithWallet([t], [0])).rejects.toThrow('read-only')
  const file = algosdk.encodeMsgpack(new algosdk.SignedTransaction({ txn: t }))
  await expect(submit([file])).rejects.toThrow('read-only')
})

test.skipIf(!live)('a seat withdrawVote simulates on the testnet gate', async () => {
  const sp = await suggested()
  const r = await simulate([call({ method: 'withdrawVote', args: [1n], sender: seat0 }, sp)])
  expect(r.failure ?? '').not.toContain('signature')
})

test('ARC-28 event selectors hash the signature without a return type', async () => {
  const { decodeEvent } = await import('../src/tx')
  // The compiled gate logs 0x0446ba9d for GrowthReserveChanged(uint64,uint64).
  const log = Uint8Array.from([0x04, 0x46, 0xba, 0x9d, ...new Uint8Array(7), 1, ...new Uint8Array(7), 5])
  expect(decodeEvent(log)?.name).toBe('GrowthReserveChanged')
})

test('wallet signs only the connected sender and must return the exact transaction reviewed', async () => {
  const account = algosdk.generateAccount()
  const payment = (amount: number) =>
    algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: account.addr,
      receiver: seat0,
      amount,
      suggestedParams: {
        fee: 1000n,
        minFee: 1000n,
        firstValid: 1n,
        lastValid: 20n,
        genesisHash: new Uint8Array(32),
        flatFee: true,
      },
    })
  const expected = payment(1000)
  const signer = async () => [payment(2000).signTxn(account.sk)]
  try {
    setSession({ address: seat0, wallet: 'test', signer })
    await expect(signWithWallet([expected], [0])).rejects.toThrow('signing account')
    setSession({ address: account.addr.toString(), wallet: 'test', signer })
    await expect(signWithWallet([expected], [0])).rejects.toThrow('different transaction')
  } finally {
    setSession({ address: null, wallet: null })
  }
})
