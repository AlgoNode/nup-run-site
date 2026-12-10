// The proof window, as the release's tests/delegation-proof-window.sh: an old unpaid request scans only the last
// 1,000 rounds, the oldest provable payment (tip-1000) is found, a funded escrow whose only payment has the wrong
// sender is unprovable, and a payment one round too old is never found. Stub algod; same shapes as algosdk 3.
import { expect, test } from 'bun:test'
import type algosdk from 'algosdk'
import { type Watch, watch } from '../src/delegation/escrow'
import { parse } from '../src/delegation/request'

const base = parse(await Bun.file(`${import.meta.dir}/fixtures/delegation-v2-grant.json`).text())
const A = base.owner
const D = base.escrow as string
const r = { ...base, escrow: D, start: 1, expiry: 3000, settle_by: 2200, amount: base.amount }

function stub(opts: { balance: number; payAt: number; sender?: string }) {
  const reads: number[] = []
  const pay = (sender: string) => ({
    signedTxn: {
      signedTxn: {
        txn: {
          type: 'pay',
          sender: { toString: () => sender },
          payment: { receiver: { toString: () => D }, amount: BigInt(r.amount) },
          note: new Uint8Array(),
          fee: 1000n,
          firstValid: 1n,
          lastValid: 1000n,
        },
      },
    },
    hasGenesisID: true,
  })
  const algod = {
    status: () => ({ do: async () => ({ lastRound: 2001n }) }),
    getApplicationBoxByName: () => ({
      do: async () => {
        throw new Error('Network request error. Received status 404: box not found')
      },
    }),
    accountInformation: () => ({
      exclude: () => ({ do: async () => ({ amount: BigInt(opts.balance), round: 2001n }) }),
    }),
    block: (n: number) => ({
      do: async () => {
        reads.push(n)
        const payset = n === opts.payAt ? [pay(opts.sender ?? A)] : []
        return { block: { header: { genesisID: 'testnet-v1.0' }, payset } }
      },
    }),
    getBlockTxids: () => ({ do: async () => ({ blocktxids: ['A'.repeat(52)] }) }),
  }
  return { algod: algod as unknown as algosdk.Algodv2, reads }
}

async function run(algod: algosdk.Algodv2, from: number): Promise<Watch> {
  let cursor = from
  for (;;) {
    const w = await watch(algod, r, cursor)
    if (w.state !== 'waiting') return w
    if (w.cursor > 2001) return w
    cursor = w.cursor
  }
}

test('oldest provable payment (tip-1000) is found from an old request', async () => {
  const { algod, reads } = stub({ balance: r.amount, payAt: 1001 })
  const w = await run(algod, r.start)
  expect(w.state).toBe('paid')
  if (w.state === 'paid') expect(w.funding.round).toBe(1001)
  expect(reads[0]).toBe(1001)
})

test('a payment one round too old is never found: unprovable after scanning exactly the window', async () => {
  const { algod, reads } = stub({ balance: r.amount, payAt: 1000 })
  expect((await run(algod, r.start)).state).toBe('unprovable')
  expect([reads[0], reads.at(-1), reads.length]).toEqual([1001, 2001, 1001])
})

test('a funded escrow whose payment came from another sender is unprovable', async () => {
  const { algod } = stub({ balance: r.amount, payAt: 2001, sender: base.delegate })
  expect((await run(algod, 2001)).state).toBe('unprovable')
})

test('an unfunded escrow waits without reading blocks', async () => {
  const { algod, reads } = stub({ balance: 0, payAt: 0 })
  expect((await watch(algod, r, r.start)).state).toBe('waiting')
  expect(reads).toEqual([])
})
