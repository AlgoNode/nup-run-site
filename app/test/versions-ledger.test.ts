// Voting grouped by version, read from a private dev-mode ledger through the app's own sources (readBoxes and the
// block scan), on the release-proposals program. Runs only by itself, like gov-ledger.test.ts (same ledger recipe in
// its header):
//   NUP_DEV_RELEASE=<staged release dir> NUP_LEDGER=http://127.0.0.1:4631 NUP_LEDGER_DATA=<node data dir> \
//   NUP_LEDGER_BANK=<genesis address with funds> bun test test/versions-ledger.test.ts
// Keys are generated here and live in memory only.
import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import algosdk from 'algosdk'

const dev = process.env.NUP_DEV_RELEASE as string
const ledger = process.env.NUP_LEDGER as string
const run = !!(dev && ledger && process.env.NUP_LEDGER_DATA && process.env.NUP_LEDGER_BANK)

const algod = new algosdk.Algodv2('', ledger ?? 'http://127.0.0.1:1')
const acct = () => algosdk.generateAccount()
const seats = [acct(), acct(), acct()]
const robot = acct()
const bank = acct()
const addr = (a: algosdk.Account) => a.addr.toString()
const d = (n: number) => new Uint8Array(32).fill(n)
const [T1, T2, T3, M1, M2] = [d(1), d(2), d(3), d(0xa1), d(0xa2)]
const key = (p: string, b: Uint8Array) => Uint8Array.from([p.charCodeAt(0), ...b])
let appId = 0
let first = 0
let last = 0
let arc56: { methods: ConstructorParameters<typeof algosdk.ABIMethod>[0][] }

async function send(txns: algosdk.Transaction[], signers: algosdk.Account[]) {
  if (txns.length > 1) algosdk.assignGroupID(txns)
  const signed = txns.map((t, i) => algosdk.signTransaction(t, (signers[i] as algosdk.Account).sk).blob)
  await algod.sendRawTransaction(signed).do()
  const r = await algosdk.waitForConfirmation(algod, txns[txns.length - 1]?.txID() as string, 8)
  last = Number(r.confirmedRound)
  return r
}
const compile = async (path: string) =>
  new Uint8Array(Buffer.from((await algod.compile(await Bun.file(path).text()).do()).result, 'base64'))
async function pay(from: algosdk.Account, to: string, amount: number) {
  const sp = await algod.getTransactionParams().do()
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: addr(from),
    receiver: to,
    amount,
    suggestedParams: sp,
  })
}
async function appCall(who: algosdk.Account, name: string, args: algosdk.ABIValue[], boxes: Uint8Array[] = []) {
  const m = new algosdk.ABIMethod(
    arc56.methods.find((x) => x.name === name) as ConstructorParameters<typeof algosdk.ABIMethod>[0],
  )
  const sp = await algod.getTransactionParams().do()
  return algosdk.makeApplicationNoOpTxnFromObject({
    sender: addr(who),
    appIndex: appId,
    suggestedParams: { ...sp, flatFee: true, fee: 20_000n },
    appArgs: [
      m.getSelector(),
      ...m.args.map((a, i) => (a.type as algosdk.ABIType).encode(args[i] as algosdk.ABIValue)),
    ],
    boxes: boxes.map((name) => ({ appIndex: 0, name })),
  })
}
async function propose(who: algosdk.Account, v: [number, number, number], manifest: Uint8Array, digests: Uint8Array[]) {
  const { proposalDeposit } = await import('../src/contract')
  const gate = algosdk.getApplicationAddress(appId).toString()
  const bytes = Uint8Array.from(digests.flatMap((x) => [...x]))
  await send(
    [
      await pay(who, gate, proposalDeposit(digests.length)),
      await appCall(who, 'proposeRelease', [...v.map(BigInt), manifest, bytes], [key('p', manifest)]),
    ],
    [who, who],
  )
}
const approve = async (who: algosdk.Account, sequence: bigint, target: Uint8Array, manifest: Uint8Array) =>
  send(
    [
      await appCall(
        who,
        'approveRelease',
        [sequence, target, manifest],
        [key('p', manifest), key('t', target), key('H', target)],
      ),
    ],
    [who],
  )

describe.skipIf(!run)('versions on a private ledger', () => {
  beforeAll(async () => {
    arc56 = await Bun.file(join(dev, 'contract', 'Updater.arc56.json')).json()
    const g = globalThis as Record<string, unknown>
    g.__NUP__ = { ...(g.__NUP__ as object), algod: ledger, network: 'private' }
    const p = Bun.spawnSync([
      `${process.env.HOME}/go/bin/goal`,
      'clerk',
      'send',
      '-d',
      process.env.NUP_LEDGER_DATA as string,
      '-f',
      process.env.NUP_LEDGER_BANK as string,
      '-t',
      addr(bank),
      '-a',
      '1000000000',
    ])
    if (p.exitCode !== 0) throw new Error(`goal clerk send failed: ${p.stderr}`)
    for (const a of [...seats, robot]) await send([await pay(bank, addr(a), 5_000_000)], [bank])
    const sp = await algod.getTransactionParams().do()
    const reg = await send(
      [
        algosdk.makeApplicationCreateTxnFromObject({
          sender: addr(bank),
          suggestedParams: sp,
          onComplete: algosdk.OnApplicationComplete.NoOpOC,
          approvalProgram: await compile(join(dev, 'contract/delegation/approval.teal')),
          clearProgram: await compile(join(dev, 'contract/delegation/clear.teal')),
          numGlobalInts: 0,
          numGlobalByteSlices: 0,
          numLocalInts: 0,
          numLocalByteSlices: 0,
        }),
      ],
      [bank],
    )
    const registry = Number(reg.applicationIndex)
    await send([await pay(bank, algosdk.getApplicationAddress(registry).toString(), 100_000)], [bank])
    const create = new algosdk.ABIMethod(
      arc56.methods.find((m) => m.name === 'create') as ConstructorParameters<typeof algosdk.ABIMethod>[0],
    )
    const types = create.args.map((x) => x.type as algosdk.ABIType)
    const gate = await send(
      [
        algosdk.makeApplicationCreateTxnFromObject({
          sender: addr(bank),
          suggestedParams: { ...sp, flatFee: true, fee: 20_000n },
          onComplete: algosdk.OnApplicationComplete.NoOpOC,
          approvalProgram: await compile(join(dev, 'contract/approval.teal')),
          clearProgram: await compile(join(dev, 'contract/clear.teal')),
          numGlobalInts: 11,
          numGlobalByteSlices: 41,
          numLocalInts: 0,
          numLocalByteSlices: 0,
          extraPages: 2,
          foreignApps: [registry],
          appArgs: [
            create.getSelector(),
            ...[seats.map(addr), addr(seats[0] as algosdk.Account), 0, registry].map((v, i) =>
              (types[i] as algosdk.ABIType).encode(v),
            ),
          ],
        }),
      ],
      [bank],
    )
    appId = Number(gate.applicationIndex)
    first = last
    await send([await pay(bank, algosdk.getApplicationAddress(appId).toString(), 2_000_000)], [bank])
    const [s0, s1, s2] = seats as [algosdk.Account, algosdk.Account, algosdk.Account]
    // Sequence 1: a majority names the automated attester. Sequence 2: 4.4.1 (seat) gets T1 approved.
    // Sequence 3: the attester proposes 4.5.0, one seat approves it (open), one rejects.
    for (const s of [s0, s1]) await send([await appCall(s, 'setAutoAttesters', [1n, [addr(robot)]])], [s])
    await propose(s0, [4, 4, 1], M1, [T1, T2])
    for (const s of [s0, s1]) await approve(s, 2n, T1, M1)
    await propose(robot, [4, 5, 0], M2, [T3])
    await approve(s2, 3n, T3, M2)
    await send([await appCall(s1, 'reject', [3n, T3, M2], [key('H', T3)])], [s1])
  }, 120_000)

  test('the grouping reads from the chain: on-chain versions, the automated proposer, approvals and the open ballot', async () => {
    const { cfg } = await import('../src/config')
    cfg.appId = appId
    const { readBoxes } = await import('../src/read/boxes')
    const { TimeTravelSource } = await import('../src/read/source')
    const { derive, makeAbi } = await import('../src/read/history')
    const { byVersion } = await import('../src/read/versions')
    const { application } = await import('../src/chain')
    const { ballot, decodeGlobal, num } = await import('../src/contract')
    expect(cfg.algod).toBe(ledger)
    const boxes = await readBoxes(appId)
    expect(boxes.proposals.map((p) => p.version).sort()).toEqual(['4.4.1', '4.5.0'])
    const model = derive(await new TimeTravelSource(appId).scan(first, last), makeAbi(arc56))
    const state = decodeGlobal((await application(appId)).params, arc56)
    const sequence = num(state, 'sequence') ?? 0n
    expect(sequence).toBe(3n)
    const { versions, other } = byVersion(model, boxes, new Map(), {
      ballots: state.ballots.map(ballot),
      sequence,
      round: last,
    })
    expect(versions.map((g) => [g.version, g.source, g.open])).toEqual([
      ['4.5.0', 'chain', true],
      ['4.4.1', 'chain', true],
    ])
    const [v450, v441] = versions
    expect(v450?.proposals[0]).toMatchObject({ by: addr(robot), automated: true })
    expect(v450?.digests.map((x) => [x.state, x.tally?.approvals, x.tally?.rejects])).toEqual([['open', [2], [1]]])
    expect(v441?.proposals[0]).toMatchObject({ by: addr(seats[0] as algosdk.Account), automated: false })
    expect(v441?.digests.map((x) => x.state)).toEqual(['approved', 'awaiting'])
    expect(other.map((i) => i.kind)).toEqual(['decision', 'vote', 'vote', 'create'])
    console.log(`ledger gate ${appId} on ${ledger}, rounds ${first}-${last}`)
  })
})
