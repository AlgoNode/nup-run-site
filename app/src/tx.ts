// The one transaction layer every action uses: build an app call from the release's ARC-56, add payments and box
// references, simulate with empty signatures, then sign through the connected wallet or a goal-compatible file, and
// submit. Encoding, msgpack and ABI work come from algosdk; this module only wires them to the gate.
// It is loaded lazily with the action views, so the read-only governance view stays without algosdk.

import { sha512_256 } from '@noble/hashes/sha2.js'
import { decodeMulti, encode, IntMode } from 'algorand-msgpack'
import algosdk from 'algosdk'
import { cfg } from './config'
import arc56 from './generated/Updater.arc56.json'
import { getSession } from './session'

// No port argument: an empty one would clear a port given in the URL (local or private algod).
export const algod = new algosdk.Algodv2('', cfg.algod)
export const appAddress = (): string => algosdk.getApplicationAddress(cfg.appId).toString()

type MethodJson = ConstructorParameters<typeof algosdk.ABIMethod>[0]
const methods = new Map(
  (arc56 as unknown as { methods: MethodJson[] }).methods.map((m) => [m.name, new algosdk.ABIMethod(m)]),
)

/** The gate's method by name, or null when the release's ARC-56 does not have it (an older program). */
export function method(name: string): algosdk.ABIMethod | null {
  return methods.get(name) ?? null
}

export interface CallSpec {
  method: string
  args: algosdk.ABIValue[]
  sender: string
  /** Box names on the gate. */
  boxes?: Uint8Array[]
  /** Boxes on other applications (registries); with `access`, boxes of the called app may be listed here too. */
  foreignBoxes?: { appId: number; name: Uint8Array }[]
  accounts?: string[]
  apps?: number[]
  /** Flat fee in microAlgos; covers inner transactions. Default: one minimum fee. */
  fee?: number
  appId?: number
  note?: Uint8Array
  /** References as one access list (`goal app method --access`): accounts, apps, then boxes, each in given order. */
  access?: boolean
}

export async function suggested(): Promise<algosdk.SuggestedParams> {
  return algod.getTransactionParams().do()
}

export function call(spec: CallSpec, sp: algosdk.SuggestedParams): algosdk.Transaction {
  const m = method(spec.method)
  if (!m) throw new Error(`this gate's program has no ${spec.method}`)
  if (m.args.length !== spec.args.length) throw new Error(`${spec.method}: expected ${m.args.length} arguments`)
  const appId = spec.appId ?? cfg.appId
  const appArgs = [
    m.getSelector(),
    ...m.args.map((a, i) => (a.type as algosdk.ABIType).encode(spec.args[i] as algosdk.ABIValue)),
  ]
  return algosdk.makeApplicationCallTxnFromObject({
    sender: spec.sender,
    appIndex: appId,
    onComplete: algosdk.OnApplicationComplete.NoOpOC,
    appArgs,
    accounts: spec.accounts,
    foreignApps: spec.apps,
    boxes: [
      // In an access list the called app's own boxes carry index 0, as goal writes them.
      ...(spec.boxes ?? []).map((name) => ({ appIndex: spec.access ? 0 : appId, name })),
      ...(spec.foreignBoxes ?? []).map((b) => ({
        appIndex: spec.access && b.appId === appId ? 0 : b.appId,
        name: b.name,
      })),
    ],
    note: spec.note,
    convertToAccess: spec.access,
    suggestedParams: { ...sp, flatFee: true, fee: BigInt(spec.fee ?? Number(sp.minFee)) },
  })
}

export function payment(
  from: string,
  to: string,
  amount: number | bigint,
  sp: algosdk.SuggestedParams,
  fee?: number,
  note?: Uint8Array,
): algosdk.Transaction {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: from,
    receiver: to,
    amount: BigInt(amount),
    note,
    suggestedParams: { ...sp, flatFee: true, fee: BigInt(fee ?? Number(sp.minFee)) },
  })
}

/** Groups the transactions in place when there is more than one. */
export function group(txns: algosdk.Transaction[]): algosdk.Transaction[] {
  if (txns.length > 1) algosdk.assignGroupID(txns)
  return txns
}

export interface Simulation {
  ok: boolean
  /** The algod failure message, e.g. "logic eval error: … release on hold". */
  failure?: string
  failedAt?: number[]
  /** ARC-28 events the group would emit, in order. */
  events: DecodedEvent[]
}

/** Simulates the group as if signed, against current state. */
export async function simulate(txns: algosdk.Transaction[]): Promise<Simulation> {
  const req = new algosdk.modelsv2.SimulateRequest({
    txnGroups: [
      new algosdk.modelsv2.SimulateRequestTransactionGroup({
        txns: txns.map((txn) => new algosdk.SignedTransaction({ txn })),
      }),
    ],
    allowEmptySignatures: true,
  })
  const res = await algod.simulateTransactions(req).do()
  const g = res.txnGroups[0]
  if (!g) throw new Error('simulate returned no group')
  const events: DecodedEvent[] = []
  for (const r of g.txnResults) collectLogs(r.txnResult, events)
  return { ok: !g.failureMessage, failure: explain(g.failureMessage), failedAt: g.failedAt?.map(Number), events }
}

// The gate's assertion messages by pc (from the release ARC-56): algod names only the pc of a failed assert.
const errors = new Map<number, string>()
for (const e of (arc56 as unknown as { errors?: { pc: number[]; errorMessage: string }[] }).errors ?? [])
  for (const pc of e.pc) errors.set(pc, e.errorMessage)

/** Appends the gate's own message to an algod failure on the gate, e.g. "… pc=2762 … (unknown release)". */
export function explain(failure: string | undefined): string | undefined {
  const m = failure?.match(/app=(\d+), pc=(\d+)/)
  const why = m && Number(m[1]) === cfg.appId ? errors.get(Number(m[2])) : undefined
  return why ? `${why} (${failure})` : failure
}

function collectLogs(r: algosdk.modelsv2.PendingTransactionResponse, out: DecodedEvent[]): void {
  if (r.txn.txn.type === algosdk.TransactionType.appl && Number(r.txn.txn.applicationCall?.appIndex) === cfg.appId)
    for (const log of r.logs ?? []) {
      const e = decodeEvent(log)
      if (e) out.push(e)
    }
  for (const inner of r.innerTxns ?? []) collectLogs(inner, out)
}

// ARC-28 events from the release's ARC-56: selector = first 4 bytes of SHA-512/256 of "Name(types)".
interface EventJson {
  name: string
  args: { type: string; name?: string }[]
}
export interface DecodedEvent {
  name: string
  args: Record<string, algosdk.ABIValue>
}
const events = ((arc56 as unknown as { events?: EventJson[] }).events ?? []).map((e) => {
  const tuple = algosdk.ABIType.from(`(${e.args.map((a) => a.type).join(',')})`) as algosdk.ABITupleType
  const sig = `${e.name}(${e.args.map((a) => a.type).join(',')})`
  // ARC-28 hashes the signature without a return type (an ABI method selector would append one).
  const selector = sha512_256(new TextEncoder().encode(sig)).slice(0, 4)
  return { ...e, tuple, selector }
})

export function decodeEvent(log: Uint8Array): DecodedEvent | null {
  if (log.length < 4) return null
  const e = events.find((x) => x.selector.every((b, i) => log[i] === b))
  if (!e) return null
  const values = e.tuple.decode(log.slice(4)) as algosdk.ABIValue[]
  return {
    name: e.name,
    args: Object.fromEntries(e.args.map((a, i) => [a.name ?? `arg${i}`, values[i] as algosdk.ABIValue])),
  }
}

/** goal's unsigned file: each transaction as a msgpack SignedTxn without a signature, concatenated. */
export function exportUnsigned(txns: algosdk.Transaction[]): Uint8Array {
  return concat(txns.map((txn) => algosdk.encodeMsgpack(new algosdk.SignedTransaction({ txn }))))
}

/**
 * Splits a goal file (concatenated msgpack SignedTxn maps) into one encoding per transaction. Each map is decoded and
 * re-encoded canonically (sorted keys, as goal and algosdk write them); the txID check in importSigned catches any
 * difference.
 */
export function splitFile(bytes: Uint8Array): Uint8Array[] {
  return [...decodeMulti(bytes, { useMap: true, intMode: IntMode.BIGINT })].map((obj) =>
    algosdk.encodeMsgpack(algosdk.decodeSignedTransaction(encode(obj, { sortKeys: true }))),
  )
}

/** Reads a goal-signed file (concatenated SignedTxns) and checks it signs exactly the expected group. */
export function importSigned(bytes: Uint8Array, expected: algosdk.Transaction[]): Uint8Array[] {
  const out = splitFile(bytes)
  if (out.length !== expected.length)
    throw new Error(`the file holds ${out.length} transactions, expected ${expected.length}`)
  out.forEach((b, i) => {
    const s = algosdk.decodeSignedTransaction(b)
    if (s.txn.txID() !== expected[i]?.txID())
      throw new Error(`transaction ${i + 1} in the file differs from the one shown`)
    if (!s.sig && !s.msig && !s.lsig) throw new Error(`transaction ${i + 1} in the file is not signed`)
  })
  return out
}

/**
 * Signs through the connected wallet. `mine` selects the indexes the wallet signs; the others come pre-signed in
 * `presigned` (LogicSig members) or stay null.
 */
export async function signWithWallet(
  txns: algosdk.Transaction[],
  mine: number[],
  presigned: (Uint8Array | null)[] = [],
): Promise<Uint8Array[]> {
  const signer = getSession().signer
  if (!signer) throw new Error('connect a wallet first')
  const signed = await signer(txns, mine)
  return txns.map((_, i) => {
    const s = signed[i] ?? presigned[i]
    if (!s) throw new Error(`transaction ${i + 1} was not signed`)
    return s
  })
}

export interface Submitted {
  txid: string
  round: number
}

export async function submit(signed: Uint8Array[]): Promise<Submitted> {
  const { txid } = await algod.sendRawTransaction(signed).do()
  const res = await algosdk.waitForConfirmation(algod, txid, 8)
  return { txid, round: Number(res.confirmedRound) }
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export function itob(n: number | bigint): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(n))
  return b
}

export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s)
