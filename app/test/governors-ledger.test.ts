// Acceptance of the Validator page's governors panel (nodeup/B090, operator: "Show all governors on the validator
// page and their reverse NFD as well as their PQ status (native or rekeyed)"): on a private dev-mode ledger with the
// 5.1.1 tools, five seats sign their gate calls five ways and readGovernors names each one. Runs by itself with:
//   NUP_DEV_RELEASE=<staged release dir> NUP_LEDGER=http://127.0.0.1:4621 NUP_LEDGER_DATA=<node data dir>
//   NUP_LEDGER_BANK=<genesis address> NUP_LEDGER_WORK=<empty dir for Falcon key files>
//   NUP_ALGOKEY=<algokey 5.1.1+> NUP_GOAL=<goal of the same release> bun test test/governors-ledger.test.ts
// The ledger is set up as in gov-ledger.test.ts. Falcon keys are made and used through algokey pq; nothing is kept.
import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import algosdk from 'algosdk'
import { type LedgerEnv, ledgerEnv, stageGate } from './ledger/gate'

const env = ledgerEnv()
const work = process.env.NUP_LEDGER_WORK
const algokey = process.env.NUP_ALGOKEY
const run = !!(env && work && algokey)

const ed = () => algosdk.generateAccount()
const addr = (a: algosdk.Account) => a.addr.toString()

function falcon(name: string): { key: string; address: string } {
  const key = join(work as string, `${name}.key`)
  const g = Bun.spawnSync([algokey as string, 'pq', 'generate', '--scheme', 'f1', '--keyfile', key])
  if (g.exitCode !== 0) throw new Error(`algokey pq generate: ${g.stderr}`)
  const info = Bun.spawnSync([algokey as string, 'pq', 'info', '--keyfile', key]).stdout.toString()
  const address = /Address:\s*([A-Z2-7]{58})/.exec(info)?.[1]
  if (!address) throw new Error('algokey pq info printed no address')
  return { key, address }
}

describe.skipIf(!run)('governors panel on a private ledger', () => {
  let appId = 0
  let algod: algosdk.Algodv2
  let gov: typeof import('../src/validator/governors')
  // seat 0 native Falcon; seat 1 Ed25519 rekeyed to Falcon; seat 2 Ed25519; seat 3 never acts; seat 4 rekeyed to
  // another Ed25519 key.
  let f0: { key: string; address: string }
  let f1: { key: string; address: string }
  const [e1, e2, e3, e4, e5] = [ed(), ed(), ed(), ed(), ed()]

  async function sendSigned(blob: Uint8Array) {
    const { txid } = await algod.sendRawTransaction(blob).do()
    await algosdk.waitForConfirmation(algod, txid, 8)
  }
  const signFalcon = async (t: algosdk.Transaction, key: string) => {
    const unsigned = join(work as string, 'call.txn')
    const signed = join(work as string, 'call.signed')
    await Bun.write(unsigned, algosdk.encodeUnsignedSimulateTransaction(t))
    const s = Bun.spawnSync([
      algokey as string,
      'pq',
      'sign',
      '--keyfile',
      key,
      '--txfile',
      unsigned,
      '--outfile',
      signed,
    ])
    if (s.exitCode !== 0) throw new Error(`algokey pq sign: ${s.stderr}`)
    return new Uint8Array(await Bun.file(signed).arrayBuffer())
  }
  const call = async (sender: string) => {
    const sp = await algod.getTransactionParams().do()
    const arc56 = await import('../src/generated/Updater.arc56.json')
    const m = new algosdk.ABIMethod(arc56.default.methods.find((x: { name: string }) => x.name === 'checkIn') as never)
    return algosdk.makeApplicationNoOpTxnFromObject({
      sender,
      appIndex: appId,
      appArgs: [m.getSelector()],
      suggestedParams: { ...sp, flatFee: true, fee: 20_000n },
    })
  }
  const rekey = async (from: algosdk.Account, to: string) => {
    const sp = await algod.getTransactionParams().do()
    const t = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: addr(from),
      receiver: addr(from),
      amount: 0,
      rekeyTo: to,
      suggestedParams: sp,
    })
    await sendSigned(algosdk.signTransaction(t, from.sk).blob)
  }

  beforeAll(async () => {
    f0 = falcon('seat0')
    f1 = falcon('signer1')
    const seats = [f0.address, addr(e1), addr(e2), addr(e3), addr(e4)]
    const staged = await stageGate(env as LedgerEnv, seats, seats)
    appId = staged.appId
    algod = staged.algod
    gov = await import('../src/validator/governors')
    await rekey(e1, f1.address)
    await rekey(e4, addr(e5))
    await sendSigned(await signFalcon(await call(f0.address), f0.key))
    await sendSigned(await signFalcon(await call(addr(e1)), f1.key))
    await sendSigned(algosdk.signTransaction(await call(addr(e2)), e2.sk).blob)
    await sendSigned(algosdk.signTransaction(await call(addr(e4)), e5.sk).blob)
  }, 120_000)

  test('every seat is listed with its post-quantum status and last activity', async () => {
    const { governors } = await gov.readGovernors(gov.liveGovSource((env as LedgerEnv).ledger), appId)
    expect(governors.map((g) => g.address)).toEqual([f0.address, addr(e1), addr(e2), addr(e3), addr(e4)])
    expect(governors.map((g) => g.pq)).toEqual([
      'native-falcon',
      'rekeyed-falcon',
      'classic',
      'unseen',
      'rekeyed-classic',
    ])
    expect(governors[0]?.signature).toMatchObject({ kind: 'pqsig:f1', signer: null })
    expect(governors[1]?.signature).toMatchObject({ kind: 'pqsig:f1', signer: f1.address })
    expect(governors[1]?.authAddr).toBe(f1.address)
    expect(governors[4]?.signature).toMatchObject({ kind: 'sig', signer: addr(e5) })
    for (const i of [0, 1, 2, 4]) expect(governors[i]?.seen).toBe(governors[i]?.signature?.round ?? -1)
    expect(governors[3]?.seen).toBeNull()
  })

  test('a rekey after the last signature is shown as such, not as the old signer type', async () => {
    await rekey(e2, f1.address)
    const { governors } = await gov.readGovernors(gov.liveGovSource((env as LedgerEnv).ledger), appId)
    expect(governors[2]?.pq).toBe('rekeyed-since')
  })

  test('a private ledger has no NFD registry: no names, no error', async () => {
    const { reverseNames } = await import('../src/validator/nfd')
    expect((await reverseNames([f0.address])).size).toBe(0)
  })
})
