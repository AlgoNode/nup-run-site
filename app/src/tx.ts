// The one transaction layer every action uses: build an app call from the release's ARC-56, add payments and box
// references, simulate with empty signatures, then sign through the connected wallet or a goal-compatible file, and
// submit. Encoding, msgpack and ABI work come from algosdk; this module only wires them to the gate.
// It is loaded lazily with the action views, so the read-only governance view stays without algosdk.

import { sha512_256 } from '@noble/hashes/sha2.js'
import { decode, decodeMulti, encode, IntMode } from 'algorand-msgpack'
import algosdk from 'algosdk'
import { concat, hex, utf8 } from './chain'
import { cfg } from './config'
import arc56 from './generated/Updater.arc56.json'
import { getSession } from './session'

export const algod = new algosdk.Algodv2('', cfg.algod) // the port stays the URL's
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
// Signatures already held (LogicSig members) are simulated as is.
export async function simulate(
  txns: algosdk.Transaction[],
  presigned: (Uint8Array | null)[] = [],
): Promise<Simulation> {
  const req = new algosdk.modelsv2.SimulateRequest({
    txnGroups: [
      new algosdk.modelsv2.SimulateRequestTransactionGroup({
        txns: txns.map((txn, i) => {
          const held = presigned[i]
          return held ? algosdk.decodeSignedTransaction(held) : new algosdk.SignedTransaction({ txn })
        }),
      }),
    ],
    allowEmptySignatures: true,
    // A rekeyed account: simulate with the key that signs for it now, as the wallet will.
    fixSigners: true,
  })
  const res = await algod.simulateTransactions(req).do()
  const g = res.txnGroups[0]
  if (!g) throw new Error('simulate returned no group')
  const events: DecodedEvent[] = []
  for (const r of g.txnResults) collectLogs(r.txnResult, events)
  return { ok: !g.failureMessage, failure: explain(g.failureMessage), failedAt: g.failedAt?.map(Number), events }
}

// The release ARC-56 keeps the approval program's assert messages by pc; algod reports only the pc.
const errors = new Map<number, string>()
for (const s of (
  arc56 as unknown as { sourceInfo?: { approval?: { sourceInfo: { pc: number[]; errorMessage?: string }[] } } }
).sourceInfo?.approval?.sourceInfo ?? [])
  for (const pc of s.pc) if (s.errorMessage) errors.set(pc, s.errorMessage)

/** Puts the contract's own message before an algod failure on the gate: "not a current admin: … pc=2552 …". */
export function explain(failure: string | undefined): string | undefined {
  const m = failure?.match(/app=(\d+), pc=(\d+)/)
  const text = m && Number(m[1]) === cfg.appId ? errors.get(Number(m[2])) : undefined
  return text ? `${text}: ${failure}` : failure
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
/** Builds an ARC-28 decoder for an ARC-56's events (the release's by default; tests pass another release's). */
export function eventDecoder(arc: { events?: EventJson[] }): (log: Uint8Array) => DecodedEvent | null {
  const known = (arc.events ?? []).map((e) => {
    const tuple = algosdk.ABIType.from(`(${e.args.map((a) => a.type).join(',')})`) as algosdk.ABITupleType
    const sig = `${e.name}(${e.args.map((a) => a.type).join(',')})`
    // The ARC-28 signature has no return type, unlike a method selector.
    const selector = sha512_256(utf8(sig)).slice(0, 4)
    return { ...e, tuple, selector }
  })
  return (log) => {
    if (log.length < 4) return null
    const e = known.find((x) => x.selector.every((b, i) => log[i] === b))
    if (!e) return null
    const values = e.tuple.decode(log.slice(4)) as algosdk.ABIValue[]
    return {
      name: e.name,
      args: Object.fromEntries(e.args.map((a, i) => [a.name ?? `arg${i}`, values[i] as algosdk.ABIValue])),
    }
  }
}

export const decodeEvent = eventDecoder(arc56 as unknown as { events?: EventJson[] })

// The only gate calls that reach a wallet, a request file or the network, also inside mixed groups. Validators book,
// cancel and set levels; the governor guide checks in, votes on releases, holds and pauses (nodeup/B146). Seats,
// contract upgrades, install scripts and policy stay with goal on a trusted machine.
const signable = [
  ...['bookNative', 'bookReti', 'cancel', 'cancelReti', 'setLevel'],
  ...['checkIn', 'approveRelease', 'reject', 'hold', 'pause'],
]
function signableOnly(txns: algosdk.Transaction[]) {
  for (const txn of txns) {
    const app = txn.applicationCall
    if (!app) continue
    const arg = app.appArgs[0]
    if (app.appIndex === BigInt(cfg.registry) && arg && hex(arg) === hex(utf8('settle'))) continue
    if (
      app.appIndex === BigInt(cfg.appId) &&
      arg &&
      signable.some((name) => {
        const selector = method(name)?.getSelector()
        return selector && hex(selector) === hex(arg)
      })
    )
      continue
    throw new Error('This page does not sign this governance call. Use goal on a trusted machine.')
  }
}

/** goal's unsigned file: each transaction as a msgpack SignedTxn without a signature, concatenated. */
export function exportUnsigned(txns: algosdk.Transaction[]): Uint8Array {
  signableOnly(txns)
  return concat(txns.map((txn) => algosdk.encodeMsgpack(new algosdk.SignedTransaction({ txn }))))
}

/** Reads a goal-signed file (concatenated SignedTxns) and checks it signs exactly the expected group. */
export function importSigned(bytes: Uint8Array, expected: algosdk.Transaction[]): Uint8Array[] {
  const out = splitFile(bytes)
  if (out.length !== expected.length)
    throw new Error(`the file holds ${out.length} transactions, expected ${expected.length}`)
  out.forEach((b, i) => {
    const s = decode(b, { useMap: true, intMode: IntMode.BIGINT }) as Map<string, unknown>
    const txn = algosdk.decodeUnsignedTransaction(encode(s.get('txn'), { sortKeys: true }))
    if (txn.txID() !== expected[i]?.txID())
      throw new Error(`transaction ${i + 1} in the file differs from the one shown`)
    if (!['sig', 'msig', 'lsig', 'pqsig'].some((k) => s.has(k)))
      throw new Error(`transaction ${i + 1} in the file is not signed`)
  })
  return out
}

/**
 * Splits a goal file (concatenated msgpack SignedTxn maps) into one encoding per transaction, keeping every field,
 * including signature kinds algosdk does not model (algokey's Falcon `pqsig`). Each map is re-encoded canonically,
 * as goal writes it, and the pieces must add up to the file's exact bytes.
 */
export function splitFile(bytes: Uint8Array): Uint8Array[] {
  const out = [...decodeMulti(bytes, { useMap: true, intMode: IntMode.BIGINT })].map((obj) =>
    encode(obj, { sortKeys: true }),
  )
  const joined = concat(out)
  if (joined.length !== bytes.length || joined.some((b, i) => b !== bytes[i]))
    throw new Error('the file is not a canonical goal transaction file')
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
  signableOnly(txns)
  const { address, signer } = getSession()
  if (!signer) throw new Error('connect a wallet first')
  if (!address || mine.some((i) => txns[i]?.sender.toString() !== address))
    throw new Error('connect the signing account shown in the review')
  const expected = txns.map((txn) => txn.txID())
  const signed = await signer(txns, mine)
  return txns.map((_, i) => {
    const s = signed[i] ?? presigned[i]
    if (!s) throw new Error(`transaction ${i + 1} was not signed`)
    if (mine.includes(i) && algosdk.decodeSignedTransaction(s).txn.txID() !== expected[i])
      throw new Error('wallet returned a different transaction')
    return s
  })
}

export interface Submitted {
  txid: string
  round: number
}

export async function submit(signed: Uint8Array[]): Promise<Submitted> {
  signableOnly(
    signed.flatMap((bytes) =>
      splitFile(bytes).map((part) => {
        const fields = decode(part, { useMap: true, intMode: IntMode.BIGINT }) as Map<string, unknown>
        return algosdk.decodeUnsignedTransaction(encode(fields.get('txn'), { sortKeys: true }))
      }),
    ),
  )
  const { txid } = await algod.sendRawTransaction(signed).do()
  const res = await algosdk.waitForConfirmation(algod, txid, 8)
  return { txid, round: Number(res.confirmedRound) }
}
