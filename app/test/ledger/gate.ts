// Shared private-ledger setup for the gate acceptance tests (gov-ledger, governors-ledger): loads the staged
// release's ARC-56 and pins in place of the generated ones, funds a bank from the genesis wallet through goal,
// creates the pinned delegation registry and the gate with the given seats, and points the app's config at it.
import { expect, mock } from 'bun:test'
import { join } from 'node:path'
import algosdk from 'algosdk'

export interface LedgerEnv {
  dev: string
  ledger: string
  data: string
  genesisBank: string
  goal?: string
}

export function ledgerEnv(): LedgerEnv | null {
  const { NUP_DEV_RELEASE: dev, NUP_LEDGER: ledger, NUP_LEDGER_DATA: data, NUP_LEDGER_BANK: genesisBank } = process.env
  if (!dev || !ledger || !data || !genesisBank) return null
  return { dev, ledger, data, genesisBank, goal: process.env.NUP_GOAL }
}

export async function compile(algod: algosdk.Algodv2, path: string): Promise<Uint8Array> {
  const r = await algod.compile(await Bun.file(path).text()).do()
  return new Uint8Array(Buffer.from(r.result, 'base64'))
}

/** Creates registry and gate; `fund` accounts get 5 ALGO each. Returns the gate id and a bank-signing confirm. */
export async function stageGate(env: LedgerEnv, seats: string[], fund: string[], bank = algosdk.generateAccount()) {
  const algod = new algosdk.Algodv2('', env.ledger)
  const bankAddr = bank.addr.toString()
  const arc56 = await Bun.file(join(env.dev, 'contract', 'Updater.arc56.json')).json()
  const pins = await Bun.file(join(env.dev, 'lib', 'contract-pins.json')).json()
  const errors = { approval: { sourceInfo: arc56.sourceInfo.approval.sourceInfo } }
  mock.module('../../src/generated/Updater.arc56.json', () => ({ default: { ...arc56, sourceInfo: errors } }))
  mock.module('../../src/generated/contract-pins.json', () => ({ default: pins }))
  const goal = env.goal ?? `${process.env.HOME}/go/bin/goal`
  const p = Bun.spawnSync([
    goal,
    'clerk',
    'send',
    '-d',
    env.data,
    '-f',
    env.genesisBank,
    '-t',
    bankAddr,
    '-a',
    '1000000000',
  ])
  if (p.exitCode !== 0) throw new Error(`goal clerk send failed: ${p.stderr}`)
  let sp = await algod.getTransactionParams().do()
  const pay = (to: string, amount: number) =>
    algosdk.makePaymentTxnWithSuggestedParamsFromObject({ sender: bankAddr, receiver: to, amount, suggestedParams: sp })
  const confirm = async (t: algosdk.Transaction) => {
    await algod.sendRawTransaction(algosdk.signTransaction(t, bank.sk).blob).do()
    return algosdk.waitForConfirmation(algod, t.txID(), 8)
  }
  for (const a of fund) await confirm(pay(a, 5_000_000))
  const reg = await confirm(
    algosdk.makeApplicationCreateTxnFromObject({
      sender: bankAddr,
      suggestedParams: sp,
      onComplete: algosdk.OnApplicationComplete.NoOpOC,
      approvalProgram: await compile(algod, join(env.dev, 'contract/delegation/approval.teal')),
      clearProgram: await compile(algod, join(env.dev, 'contract/delegation/clear.teal')),
      // GOVERNANCE.md "Deploy a gate" step 1: three integers and one extra page, or the registry refuses its schema.
      numGlobalInts: 3,
      numGlobalByteSlices: 0,
      numLocalInts: 0,
      numLocalByteSlices: 0,
      extraPages: 1,
    }),
  )
  const registry = Number(reg.applicationIndex)
  await confirm(pay(algosdk.getApplicationAddress(registry).toString(), 100_000))
  const create = new algosdk.ABIMethod(arc56.methods.find((m: { name: string }) => m.name === 'create'))
  const approval = await compile(algod, join(env.dev, 'contract/approval.teal'))
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', approval as BufferSource)).toString('hex')
  expect(hash).toBe(pins['approval-program'])
  sp = await algod.getTransactionParams().do()
  const types = create.args.map((x) => x.type as algosdk.ABIType)
  const clear = await compile(algod, join(env.dev, 'contract/clear.teal'))
  const gate = await confirm(
    algosdk.makeApplicationCreateTxnFromObject({
      sender: bankAddr,
      suggestedParams: { ...sp, flatFee: true, fee: 20_000n },
      onComplete: algosdk.OnApplicationComplete.NoOpOC,
      approvalProgram: approval,
      clearProgram: clear,
      numGlobalInts: 17,
      numGlobalByteSlices: 44,
      numLocalInts: 0,
      numLocalByteSlices: 0,
      // Format 3 and 4 fill 3 extra pages; format 5 (8,396 bytes) needs 4, and a box reference for the write
      // budget of the bytes above 8,192 (any name, as goal's `--box str:install.sh`).
      extraPages: Math.ceil((approval.length + clear.length) / 2048) - 1,
      boxes:
        approval.length + clear.length > 8192 ? [{ appIndex: 0, name: new TextEncoder().encode('install.sh') }] : [],
      foreignApps: [registry],
      appArgs: [
        create.getSelector(),
        // create(admins, guardian, Réti registry, delegation registry, upgrade wait): no Réti registry, the shortest wait.
        ...[seats, seats[0] as string, 0, registry, 900].map((v, i) => (types[i] as algosdk.ABIType).encode(v)),
      ],
    }),
  )
  const appId = Number(gate.applicationIndex)
  await confirm(pay(algosdk.getApplicationAddress(appId).toString(), 2_000_000))
  const g = globalThis as Record<string, unknown>
  g.__NUP__ = { ...(g.__NUP__ as object), appId: String(appId), algod: env.ledger, network: 'private' }
  return { appId, algod, bank, confirm, pay: (to: string, amount: number) => confirm(pay(to, amount)) }
}
