// End to end on a private devMode ledger with the release's delegation registry (lane scratch script ledger.sh,
// modelled on the release's tests/delegation-registry.sh): generate B, A pays the exact amount, find the payment,
// settle with the inclusion proof, revoke with a second payment, and refund an unsettled request after its last
// settlement round. Skipped unless NUP_LEDGER (and its token, registry ID, data dir and funding account) are set.
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import algosdk from 'algosdk'
import { newDelegate } from '../src/delegation/delegate'
import {
  box,
  type Escrow,
  ownerPayment,
  prepare,
  refundTxn,
  settleGroup,
  verify,
  watch,
} from '../src/delegation/escrow'
import {
  type DelegationRequest,
  decodeGrant,
  hexOf,
  keyOf,
  nativeScope,
  parse,
  registryVersion,
  serialize,
} from '../src/delegation/request'

const env = process.env
const url = env.NUP_LEDGER
// A in-process test key for owner A, funded by the ledger's genesis wallet through goal (NUP_LEDGER_DATA, _FUNDER).
function fundedOwner(): algosdk.Account {
  const owner = algosdk.generateAccount()
  const p = Bun.spawnSync(
    ['goal', 'clerk', 'send', '-f', env.NUP_LEDGER_FUNDER as string, '-t', owner.addr.toString(), '-a', '30000000'],
    {
      env: { ...env, ALGORAND_DATA: env.NUP_LEDGER_DATA },
    },
  )
  if (p.exitCode !== 0) throw new Error(`funding A failed: ${p.stderr.toString()}`)
  return owner
}
type Saved = DelegationRequest & { escrow: string }

test.skipIf(!url)(
  'private ledger: generate B, pay, settle, revoke, refund',
  async () => {
    const u = new URL(url as string)
    const algod = new algosdk.Algodv2(env.NUP_LEDGER_TOKEN as string, `${u.protocol}//${u.hostname}`, u.port)
    const registry = Number(env.NUP_LEDGER_REGISTRY)
    const teal = await Bun.file(join(import.meta.dir, '../src/generated/escrow.teal')).text()
    const owner = fundedOwner()
    const a = owner.addr.toString()
    const app = await algod.getApplicationByID(registry).do()
    const version = registryVersion(
      app.params?.approvalProgram as Uint8Array,
      app.params?.clearStateProgram as Uint8Array,
    )
    expect(version).toBe(2)

    const sp0 = await algod.getTransactionParams().do()
    const genesis = Buffer.from(sp0.genesisHash as Uint8Array).toString('base64')
    const tip = async () => Number((await algod.status().do()).lastRound)
    const send = async (signed: Uint8Array[]) => {
      const { txid } = await algod.sendRawTransaction(signed).do()
      return Number((await algosdk.waitForConfirmation(algod, txid, 8)).confirmedRound)
    }
    // devMode makes a block per transaction: a zero self-payment moves the ledger on.
    const tick = async () => {
      const sp = await algod.getTransactionParams().do()
      const t = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
        sender: a,
        receiver: a,
        amount: 0,
        suggestedParams: sp,
      })
      await send([t.signTxn(owner.sk)])
    }
    const pay = async (r: Saved) => {
      const sp = await algod.getTransactionParams().do()
      const round = await send([ownerPayment(r, sp).signTxn(owner.sk)])
      await tick()
      return round
    }
    const settle = async (r: Saved, e: Escrow, from: number) => {
      const w = await watch(algod, r, from)
      expect(w.state).toBe('paid')
      if (w.state !== 'paid') throw new Error(w.state)
      const g = await settleGroup(algod, r, e, w.funding)
      await send(g.signed)
      expect((await watch(algod, r, from)).state).toBe('settled')
    }

    // B: 25 words shown once, then wiped; only its address is kept.
    const b = newDelegate()
    expect(b.words().split(' ')).toHaveLength(25)
    b.wipe()
    expect(() => b.words()).toThrow()

    const scope = nativeScope(4242, [a])
    const start = await tip()
    const terms = {
      owner: a,
      delegate: b.address,
      registry,
      scope,
      kind: 0 as const,
      genesis,
      start,
      minFee: 1000,
      version,
    }
    const grant = await prepare(algod, teal, { ...terms, expiry: start + 5000 })
    // The request file round-trips and recompiles to the same D.
    const e = await verify(algod, teal, parse(serialize(grant)))
    expect(e.address).toBe(grant.escrow)
    expect((await watch(algod, grant, start)).state).toBe('waiting')
    const paid = await pay(grant)
    await settle(grant, e, paid - 3)
    const record = await box(algod, registry, keyOf(grant.escrow))
    expect(decodeGrant(record as Uint8Array)).toEqual({
      owner: a,
      delegate: b.address,
      scope,
      expiry: grant.expiry,
      active: true,
    })
    expect(Number((await algod.accountInformation(b.address).do()).amount)).toBe(100000 + 12 * 259 * 1000)

    // Revoke: A pays a revocation escrow whose scope is the grant's key; settling flips the grant's status byte.
    const r1 = await tip()
    const revoke = await prepare(algod, teal, {
      ...terms,
      delegate: a,
      kind: 1,
      scope: hexOf(keyOf(grant.escrow)),
      start: r1,
      expiry: grant.expiry,
    })
    expect(revoke.amount).toBe(131700)
    const er = await verify(algod, teal, revoke)
    await settle(revoke, er, (await pay(revoke)) - 1)
    expect(decodeGrant((await box(algod, registry, keyOf(grant.escrow))) as Uint8Array).active).toBe(false)

    // Refund: an unsettled grant request closes back to A only after its last settlement round.
    const r2 = await tip()
    const late = await prepare(algod, teal, { ...terms, start: r2, expiry: r2 + 4 })
    const el = await verify(algod, teal, late)
    await pay(late)
    await expect(refundTxn(algod, late, el)).rejects.toThrow('refundable after round')
    while ((await tip()) < (late.settle_by as number)) await tick()
    expect((await watch(algod, late, r2)).state).toBe('ended')
    const before = Number((await algod.accountInformation(a).do()).amount)
    const refund = await refundTxn(algod, late, el)
    expect(refund.balance).toBe(late.amount)
    await send(refund.signed)
    expect(Number((await algod.accountInformation(late.escrow).do()).amount)).toBe(0)
    expect(Number((await algod.accountInformation(a).do()).amount)).toBe(before + late.amount - 1000)
  },
  120_000,
)

// CLI interop on the same ledger: the release's prepare_delegation resumes a request the app wrote (it revalidates
// every term and recompiles D with goal), and the app settles a request the CLI wrote.
const cli = (release: string, work: string, r: DelegationRequest, file: string) => {
  const script = `set -euo pipefail; root=$1; bin=$(dirname "$(type -P goal)"); data=$2; cd "$2"
source "$root/lib/booking.sh"; source "$root/lib/delegation.sh"; delegation_goal() { "$bin/goal" "$@" 9>&-; }
shift 2; prepare_delegation "$PWD" "$@"`
  const args = [file, r.owner, r.delegate, r.registry, r.expiry, r.scope, r.kind, r.genesis, r.start, r.min_fee].map(
    String,
  )
  const p = Bun.spawnSync(['bash', '-c', script, 'cli', release, work, ...args])
  if (p.exitCode !== 0) throw new Error(`prepare_delegation failed: ${p.stderr.toString()}`)
  return p.stdout.toString().trim()
}

test.skipIf(!url || !env.NUP_RELEASE)(
  'private ledger: requests move between the CLI and the app',
  async () => {
    const u = new URL(url as string)
    const algod = new algosdk.Algodv2(env.NUP_LEDGER_TOKEN as string, `${u.protocol}//${u.hostname}`, u.port)
    const teal = await Bun.file(join(import.meta.dir, '../src/generated/escrow.teal')).text()
    const owner = fundedOwner()
    const a = owner.addr.toString()
    const sp = await algod.getTransactionParams().do()
    const start = Number((await algod.status().do()).lastRound)
    const terms = {
      owner: a,
      delegate: newDelegate().address,
      registry: Number(env.NUP_LEDGER_REGISTRY),
      scope: nativeScope(4243, [a]),
      kind: 0 as const,
      genesis: Buffer.from(sp.genesisHash as Uint8Array).toString('base64'),
      start,
      expiry: start + 5000,
      minFee: 1000,
      version: 2 as const,
    }
    const work = (
      await Bun.$`mktemp -d ${env.NUP_LEDGER_WORK ?? '/home/urtho/dev/tmp/nup-spa-p5'}/interop.XXXXXX`.text()
    ).trim()
    // App → CLI.
    const mine = await prepare(algod, teal, terms)
    await Bun.write(join(work, 'app.json'), serialize(mine))
    expect(cli(env.NUP_RELEASE as string, work, mine, join(work, 'app.json'))).toBe(mine.escrow)
    // CLI → app: the CLI's new file parses, keeps its bytes and settles here.
    const fresh = { ...mine, delegate: newDelegate().address }
    const d = cli(env.NUP_RELEASE as string, work, fresh, join(work, 'cli.json'))
    const text = await Bun.file(join(work, 'cli.json')).text()
    const theirs = parse(text) as Saved
    expect(serialize(theirs)).toBe(text)
    expect(theirs.escrow).toBe(d)
    const e = await verify(algod, teal, theirs)
    const { txid } = await algod
      .sendRawTransaction(ownerPayment(theirs, await algod.getTransactionParams().do()).signTxn(owner.sk))
      .do()
    const round = Number((await algosdk.waitForConfirmation(algod, txid, 8)).confirmedRound)
    const t = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: a,
      receiver: a,
      amount: 0,
      suggestedParams: await algod.getTransactionParams().do(),
    })
    await algod.sendRawTransaction(t.signTxn(owner.sk)).do()
    await algosdk.waitForConfirmation(algod, t.txID(), 8)
    const w = await watch(algod, theirs, round)
    if (w.state !== 'paid') throw new Error(w.state)
    const g = await settleGroup(algod, theirs, e, w.funding)
    await algod.sendRawTransaction(g.signed).do()
    await algosdk.waitForConfirmation(algod, g.txns[0]?.txID() as string, 8)
    expect((await watch(algod, theirs, round)).state).toBe('settled')
    await Bun.$`rm -r ${work}`
  },
  120_000,
)
