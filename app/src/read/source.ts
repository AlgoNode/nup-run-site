// Where governance history comes from: one ChainSource interface, two implementations.
// - Time travel (dt-algod, the configured algod): /v2/applications/{id}/versions lists the rounds where the gate's
//   state changed; each such block is read as msgpack (JSON mangles bytes) and its top-level calls to the gate kept.
//   Event-only calls (automated attests, repeat check-ins) leave no state change, so a block scan covers them.
// - Indexer (cfg.indexer): /v2/transactions filtered by application id finds every call directly. Used when
//   /versions answers 403/404 or fails. Unfiltered indexer searches time out; every query here is filtered.
// Loaded lazily with history: algosdk decodes the blocks.
import algosdk from 'algosdk'
import { b64, getJson, HttpError } from '../chain'
import { cfg } from '../config'
import { algod } from '../tx'

/** A top-level application call to the gate, as recorded on chain. */
export interface GateCall {
  round: number
  /** Block time, UNIX seconds. */
  time: number
  txid: string
  sender: string
  appArgs: Uint8Array[]
  logs: Uint8Array[]
  /** The call that created the gate. */
  create: boolean
  /** An application update: replaces the gate's programs (on a pre-minted app ID, installs the gate). */
  update?: boolean
}

export interface ChainSource {
  readonly name: 'time travel' | 'indexer'
  /** The gate's recorded history (time travel: calls in the rounds where its state changed). */
  history(): Promise<GateCall[]>
  /** Every call to the gate in rounds [from, to]. */
  scan(from: number, to: number, progress?: (done: number, total: number) => void): Promise<GateCall[]>
}

/** Reads blocks a few at a time so the free endpoints see a handful of requests in flight. */
async function blocks(rounds: number[], appId: number, tick?: () => void): Promise<GateCall[]> {
  const out: GateCall[] = []
  for (let i = 0; i < rounds.length; i += 6) {
    const batch = await Promise.all(rounds.slice(i, i + 6).map((r) => blockCalls(r, appId)))
    for (const calls of batch) {
      out.push(...calls)
      tick?.()
    }
  }
  return out
}

/** The gate's top-level calls in one block. The block strips genesis id/hash from its transactions; both are put
 * back so the transaction ids match what wallets and explorers show. */
export async function blockCalls(round: number, appId = cfg.appId): Promise<GateCall[]> {
  const { block } = await algod.block(round).do()
  const h = block.header
  const out: GateCall[] = []
  for (const s of block.payset) {
    const txn = s.signedTxn.signedTxn.txn
    const ad = s.signedTxn.applyData
    if (txn.type !== algosdk.TransactionType.appl || !txn.applicationCall) continue
    const id = Number(txn.applicationCall.appIndex)
    const create = id === 0 && Number(ad.applicationID ?? 0) === appId
    if (id !== appId && !create) continue
    const enc = txn.toEncodingData()
    if (s.hasGenesisID) enc.set('gen', h.genesisID)
    enc.set('gh', h.genesisHash)
    out.push({
      round,
      time: Number(h.timestamp),
      txid: algosdk.Transaction.fromEncodingData(enc).txID(),
      sender: txn.sender.toString(),
      appArgs: txn.applicationCall.appArgs.map((a) => new Uint8Array(a)),
      logs: (ad.evalDelta?.logs ?? []).map((l) => new Uint8Array(l)),
      create,
      update: txn.applicationCall.onComplete === algosdk.OnApplicationComplete.UpdateApplicationOC,
    })
  }
  return out
}

interface Versions {
  'next-token'?: string
  versions: { round: number; deleted: boolean }[]
}

export class TimeTravelSource implements ChainSource {
  readonly name = 'time travel'
  constructor(readonly appId = cfg.appId) {}

  /** Rounds where the gate's global state changed, oldest first. */
  async rounds(): Promise<number[]> {
    const rounds: number[] = []
    let next: string | undefined
    do {
      const q = `limit=1000&order=asc${next ? `&next=${next}` : ''}`
      const r = await getJson<Versions>(cfg.algod, `/v2/applications/${this.appId}/versions?${q}`)
      for (const v of r.versions) rounds.push(v.round)
      next = r['next-token']
    } while (next)
    return rounds
  }

  async history(): Promise<GateCall[]> {
    return blocks(await this.rounds(), this.appId)
  }

  async scan(from: number, to: number, progress?: (done: number, total: number) => void): Promise<GateCall[]> {
    const rounds = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i)
    let done = 0
    return blocks(rounds, this.appId, () => progress?.(++done, rounds.length))
  }
}

interface IndexerTxn {
  id: string
  'confirmed-round': number
  'round-time': number
  sender: string
  'created-application-index'?: number
  'application-transaction'?: { 'application-id': number; 'application-args'?: string[]; 'on-completion'?: string }
  logs?: string[]
}

export class IndexerSource implements ChainSource {
  readonly name = 'indexer'
  constructor(readonly appId = cfg.appId) {}

  private async query(range: string): Promise<GateCall[]> {
    const out: GateCall[] = []
    let next: string | undefined
    do {
      const q = `application-id=${this.appId}&limit=1000${range}${next ? `&next=${encodeURIComponent(next)}` : ''}`
      const r = await getJson<{ transactions: IndexerTxn[]; 'next-token'?: string }>(
        cfg.indexer,
        `/v2/transactions?${q}`,
      )
      for (const t of r.transactions) {
        const app = t['application-transaction']
        const create = app?.['application-id'] === 0 && t['created-application-index'] === this.appId
        if (!app || (app['application-id'] !== this.appId && !create)) continue
        out.push({
          round: t['confirmed-round'],
          time: t['round-time'],
          txid: t.id,
          sender: t.sender,
          appArgs: (app['application-args'] ?? []).map(b64),
          logs: (t.logs ?? []).map(b64),
          create,
          update: app['on-completion'] === 'update',
        })
      }
      next = r.transactions.length ? r['next-token'] : undefined
    } while (next)
    return out
  }

  history(): Promise<GateCall[]> {
    return this.query('')
  }

  scan(from: number, to: number): Promise<GateCall[]> {
    return this.query(`&min-round=${from}&max-round=${to}`)
  }
}

/** Time travel when the algod offers /versions, else the indexer (403/404 after the promo ends, or any failure). */
export async function pickSource(appId = cfg.appId): Promise<ChainSource> {
  try {
    await getJson(cfg.algod, `/v2/applications/${appId}/versions?limit=1`)
    return new TimeTravelSource(appId)
  } catch (e) {
    if (!cfg.indexer) throw e instanceof HttpError ? e : new Error('no history source: /versions failed, no indexer')
    return new IndexerSource(appId)
  }
}
