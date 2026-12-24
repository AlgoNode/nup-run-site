// The shared transaction layer against the live mainnet gate 3814814814: a seat's withdrawVote simulates with an empty
// signature (no keys needed), signing and export of calls outside the guides are refused, and unknown methods are refused.
import { expect, test } from 'bun:test'
import algosdk from 'algosdk'
import { setSession } from '../src/session'
import { call, exportUnsigned, method, signWithWallet, simulate, submit, suggested } from '../src/tx'

const seat0 = 'HEHACPBR64ZWDSQ2WJKJEVNHOLRGDPNUZPZ5KXJRGGL7C4OVDIYJ7MLSJ4'
const live = process.env.NUP_LIVE === '1'

test('methods come from the release ARC-56', () => {
  expect(method('approveRelease')?.getSignature()).toBe('approveRelease(uint64,byte[32],byte[32],uint8)void')
  expect(method('noSuchMethod')).toBeNull()
})

test('a governance call outside the governor guide cannot be exported, signed or broadcast', async () => {
  const sp = {
    fee: 0n,
    minFee: 1000n,
    firstValid: 1n,
    lastValid: 1000n,
    genesisID: 'mainnet-v1.0',
    genesisHash: new Uint8Array(32),
    flatFee: true,
  }
  const refused = 'does not sign this governance call'
  const t = call({ method: 'rotateGuardian', args: [1n, seat0], sender: seat0 }, sp)
  expect(() => exportUnsigned([t])).toThrow(refused)
  await expect(signWithWallet([t], [0])).rejects.toThrow(refused)
  // Also behind a call the guide may sign.
  expect(() => exportUnsigned([call({ method: 'checkIn', args: [], sender: seat0 }, sp), t])).toThrow(refused)
  const file = algosdk.encodeMsgpack(new algosdk.SignedTransaction({ txn: t }))
  await expect(submit([file])).rejects.toThrow(refused)
})

test.skipIf(!live)('a seat withdrawVote simulates on the mainnet gate', async () => {
  const sp = await suggested()
  const r = await simulate([call({ method: 'withdrawVote', args: [1n], sender: seat0 }, sp)])
  expect(r.failure ?? '').not.toContain('signature')
})

test('ARC-28 event selectors hash the signature without a return type', async () => {
  const { decodeEvent } = await import('../src/tx')
  // The compiled gate (NodeUp 0.5.14 contract/approval.teal) logs 0xe9506e0a for
  // PolicyChanged(uint64,uint64,uint64,uint64,uint64,uint64) and 0x97e0681b for
  // BootstrapChanged(uint64,byte[32],byte[32],byte[64]).
  const word = (v: number) => [...new Uint8Array(7), v]
  const policy = Uint8Array.from([0xe9, 0x50, 0x6e, 0x0a, ...[1, 15, 20, 100, 5, 200].flatMap(word)])
  expect(decodeEvent(policy)?.name).toBe('PolicyChanged')
  const bootstrap = Uint8Array.from([0x97, 0xe0, 0x68, 0x1b, ...word(2), ...new Uint8Array(128)])
  expect(decodeEvent(bootstrap)?.name).toBe('BootstrapChanged')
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
