// The escrow D and its three LogicSig actions, as lib/delegation.sh builds them: compile the release's escrow
// template with the request's parameters (algod /v2/teal/compile, refusing a salted program like the CLI), find A's
// confirmed payment in the block payset, then settle (deposit, registry call with the inclusion proof, close to B)
// or refund (close back to A after the last settlement round).
import algosdk from 'algosdk'
import { concat, itob, utf8 } from '../tx'
import {
  candidate,
  type DelegationRequest,
  fromHex,
  keyOf,
  lastSettleRound,
  params,
  payload,
  registryAddress,
  storage,
  type Terms,
} from './request'

export interface Escrow {
  program: Uint8Array
  address: string
  lsig: algosdk.LogicSigAccount
}

const bytesEqual = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * compile_delegation: the template with TMPL_GRANT substituted, compiled as-is and again with
 * `#pragma autosalt false`. Different bytes mean algod salted an on-curve program hash: null (choose a new nonce).
 */
export async function compileEscrow(
  algod: algosdk.Algodv2,
  teal: string,
  r: DelegationRequest,
): Promise<Escrow | null> {
  const p = params(r)
  const source = teal.replace('TMPL_GRANT', Array.from(p, (x) => x.toString(16).padStart(2, '0')).join(''))
  const nl = source.indexOf('\n')
  const plain = `${source.slice(0, nl + 1)}#pragma autosalt false\n${source.slice(nl + 1)}`
  const [a, b] = await Promise.all([algod.compile(source).do(), algod.compile(plain).do()])
  const program = Uint8Array.from(atob(a.result), (c) => c.charCodeAt(0))
  const unsalted = Uint8Array.from(atob(b.result), (c) => c.charCodeAt(0))
  if (!bytesEqual(program, unsalted)) return null
  // AVM 13 `pushbytes` of the 112-byte literal opens the program, as the registry rebuilds it.
  if (!bytesEqual(program.slice(0, 115), concat([Uint8Array.of(0x0d, 0x80, 0x70), p])))
    throw new Error('algod compiled an unexpected escrow program')
  const lsig = new algosdk.LogicSigAccount(program)
  return { program, address: lsig.address().toString(), lsig }
}

/** prepare_delegation: draw nonces until the escrow compiles without salt (at most 128 tries). */
export async function prepare(
  algod: algosdk.Algodv2,
  teal: string,
  t: Terms,
): Promise<DelegationRequest & { escrow: string }> {
  for (let i = 0; i < 128; i++) {
    const r = candidate(t)
    const e = await compileEscrow(algod, teal, r)
    if (e) return { ...r, escrow: e.address }
  }
  throw new Error('could not find an unsalted escrow program')
}

/** Recompiles a saved request and checks its escrow address (the CLI does this before every action). */
export async function verify(algod: algosdk.Algodv2, teal: string, r: DelegationRequest): Promise<Escrow> {
  const e = await compileEscrow(algod, teal, r)
  if (!e) throw new Error('this request compiles to a salted program')
  if (r.escrow && e.address !== r.escrow) throw new Error('saved escrow address differs from the compiled program')
  return e
}

/** A's payment: one standalone PAY of the exact amount, no note, group, lease, rekey or close. */
export function ownerPayment(
  r: DelegationRequest & { escrow: string },
  sp: algosdk.SuggestedParams,
): algosdk.Transaction {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: r.owner,
    receiver: r.escrow,
    amount: r.amount,
    suggestedParams: { ...sp, flatFee: true, fee: BigInt(r.min_fee) },
  })
}

/** Pera's payment link, as the CLI's QR (show_delegation_qr): the note stays empty. */
export const paymentUri = (r: DelegationRequest & { escrow: string }) => `perawallet://${r.escrow}?amount=${r.amount}`

export interface Funding {
  round: number
  idx: number
  txid: string
  fee: number
  fv: number
  lv: number
  /** The genesis ID when the block kept it for this transaction (hgi), else empty. */
  gen: string
}

const isCanonicalPay = (t: algosdk.Transaction, r: DelegationRequest & { escrow: string }): boolean =>
  t.type === algosdk.TransactionType.pay &&
  t.sender.toString() === r.owner &&
  t.payment?.receiver.toString() === r.escrow &&
  t.payment.amount === BigInt(r.amount) &&
  !t.payment.closeRemainderTo &&
  t.note.length === 0 &&
  !t.lease?.length &&
  !t.rekeyTo &&
  !t.group?.some((b) => b !== 0)

/** The matching payment in one block, if any (watch_delegation's payset scan). */
export async function fundingIn(
  algod: algosdk.Algodv2,
  r: DelegationRequest & { escrow: string },
  round: number,
): Promise<Funding | null> {
  const { block } = await algod.block(round).do()
  const idx = block.payset.findIndex((s) => isCanonicalPay(s.signedTxn.signedTxn.txn, r))
  if (idx < 0) return null
  const entry = block.payset[idx]
  if (!entry) return null
  const t = entry.signedTxn.signedTxn.txn
  const ids = await algod.getBlockTxids(round).do()
  const txid = ids.blocktxids[idx]
  if (!txid || !/^[A-Z2-7]{52}$/.test(txid)) throw new Error('funding transaction ID unavailable')
  return {
    round,
    idx,
    txid,
    fee: Number(t.fee),
    fv: Number(t.firstValid),
    lv: Number(t.lastValid),
    gen: entry.hasGenesisID ? block.header.genesisID : '',
  }
}

export type Watch =
  | { state: 'settled' }
  | { state: 'ended'; why: string; refund: boolean }
  | { state: 'waiting'; tip: number; balance: number; cursor: number }
  | { state: 'paid'; tip: number; funding: Funding }
  | { state: 'unprovable'; tip: number }

/** Box name of D in the registry. */
export const grantBoxName = (escrow: string): Uint8Array => keyOf(escrow)

export async function box(algod: algosdk.Algodv2, app: number, name: Uint8Array): Promise<Uint8Array | null> {
  try {
    return (await algod.getApplicationBoxByName(app, name).do()).value
  } catch (e) {
    if (e instanceof Error && /404|not found|box not found/i.test(e.message)) return null
    throw e
  }
}

/**
 * One pass of watch_delegation from `cursor`: settled already, too late, still waiting, or the payment found.
 * Scans at most `limit` blocks per pass; the caller keeps the returned cursor.
 */
export async function watch(
  algod: algosdk.Algodv2,
  r: DelegationRequest & { escrow: string },
  from: number,
  limit = 50,
): Promise<Watch> {
  const tip = Number((await algod.status().do()).lastRound)
  const record = await box(algod, r.registry, grantBoxName(r.escrow))
  if (record) {
    if (r.kind === 1 && record.length === 1 && record[0] === 0) return { state: 'settled' }
    if (r.kind === 0 && record.length === 105 && record[104] === 1 && tip <= r.expiry) return { state: 'settled' }
    return { state: 'ended', why: 'this escrow is consumed, revoked or expired', refund: false }
  }
  const settleBy = lastSettleRound(r)
  if (tip >= settleBy) return { state: 'ended', why: `the settlement window ended at round ${settleBy}`, refund: true }
  let cursor = Math.max(from, r.start, tip - 1000)
  const acct = await algod.accountInformation(r.escrow).exclude('all').do()
  const balance = Number(acct.amount)
  const at = Number(acct.round)
  if (balance === 0 && cursor <= at) return { state: 'waiting', tip, balance, cursor: at + 1 }
  const end = Math.min(tip, cursor + limit - 1)
  for (; cursor <= end; cursor++) {
    const funding = await fundingIn(algod, r, cursor)
    if (funding) return { state: 'paid', tip, funding }
  }
  if (balance > 0 && cursor > tip && at <= tip) return { state: 'unprovable', tip }
  return { state: 'waiting', tip, balance, cursor }
}

const suggestedFor = (
  sp: algosdk.SuggestedParams,
  fee: number,
  first: number,
  last: number,
): algosdk.SuggestedParams => ({
  ...sp,
  flatFee: true,
  fee: BigInt(fee),
  firstValid: BigInt(first),
  lastValid: BigInt(last),
})

/**
 * settle_delegation: deposit to the registry, the registry's `settle` call with the payment proof, and D's close
 * to B, valid from tip+1 for 13 rounds, within the proof window and the settlement deadline. Returns the group
 * and its LogicSig-signed bytes.
 */
export async function settleGroup(
  algod: algosdk.Algodv2,
  r: DelegationRequest & { escrow: string },
  e: Escrow,
  f: Funding,
): Promise<{ txns: algosdk.Transaction[]; signed: Uint8Array[] }> {
  const [sp, st] = await Promise.all([algod.getTransactionParams().do(), algod.status().do()])
  const tip = Number(st.lastRound)
  const first = tip + 1
  const last = Math.min(first + 12, f.round + 1001, lastSettleRound(r))
  if (!(f.round < first && first <= last)) throw new Error('payment proof or settlement window has expired')
  const proof = await algod.getTransactionProof(f.round, f.txid).hashType('sha512_256').do()
  if (Number(proof.idx) !== f.idx || proof.hashtype !== 'sha512_256' || proof.stibhash.length !== 32)
    throw new Error('unexpected payment proof')
  const fields = concat([f.round, f.idx, r.amount, f.fee, f.fv, f.lv].map(itob))
  const branch = concat([proof.stibhash, proof.proof])
  const fee = r.min_fee
  const reg = registryAddress(r.registry)
  const deposit = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: r.escrow,
    receiver: reg,
    amount: storage(r.kind),
    suggestedParams: suggestedFor(sp, fee, first, last),
  })
  const boxes = [{ appIndex: r.registry, name: keyOf(r.escrow) }]
  if (r.kind === 1) boxes.push({ appIndex: r.registry, name: fromHex(r.scope) })
  const call = algosdk.makeApplicationNoOpTxnFromObject({
    sender: r.escrow,
    appIndex: r.registry,
    appArgs: [utf8('settle'), params(r), fields, utf8(f.gen), branch, payload(r)],
    boxes,
    suggestedParams: suggestedFor(sp, 14 * fee, first, last),
  })
  const close = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: r.escrow,
    receiver: r.delegate,
    amount: 0,
    closeRemainderTo: r.delegate,
    suggestedParams: suggestedFor(sp, fee, first, last),
  })
  const txns = algosdk.assignGroupID([deposit, call, close])
  return { txns, signed: txns.map((t) => algosdk.signLogicSigTransactionObject(t, e.lsig).blob) }
}

/** refund-delegation: D closes its whole balance to A, from the round after the last settlement round. */
export async function refundTxn(
  algod: algosdk.Algodv2,
  r: DelegationRequest & { escrow: string },
  e: Escrow,
): Promise<{ txns: algosdk.Transaction[]; signed: Uint8Array[]; balance: number }> {
  const [sp, st] = await Promise.all([algod.getTransactionParams().do(), algod.status().do()])
  const round = Number(st.lastRound)
  const settleBy = lastSettleRound(r)
  if (round < settleBy) throw new Error(`the escrow is refundable after round ${settleBy}`)
  const balance = Number((await algod.accountInformation(r.escrow).exclude('all').do()).amount)
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: r.escrow,
    receiver: r.owner,
    amount: 0,
    closeRemainderTo: r.owner,
    suggestedParams: suggestedFor(sp, Number(sp.minFee), round + 1, round + 13),
  })
  return { txns: [txn], signed: [algosdk.signLogicSigTransactionObject(txn, e.lsig).blob], balance }
}
