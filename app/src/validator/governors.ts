// The gate's governors (admin seats a0…a10) for the Validator page: each seat's last activity and its post-quantum
// status. An address cannot say whether a Falcon or an Ed25519 key controls it (go-algorand derives salted addresses
// from scheme, salt and key), so the status comes from the chain:
//   - auth-addr from /v2/accounts (rekeyed or not, now);
//   - the signature on the seat's latest gate call, from its block read as msgpack: `pqsig` with scheme "f1" is
//     Falcon-1024, `sgnr` names the rekeyed signer. algosdk's block model drops `pqsig`, so the block is decoded raw.
// Shape checked on a 5.1.1 private ledger (native Falcon: pqsig, no sgnr; rekeyed: pqsig + sgnr = auth-addr).
import { decode, IntMode } from 'algorand-msgpack'
import { type AppParams, address, getJson, HttpError } from '../chain'
import { cfg } from '../config'
import { decodeGlobal } from '../contract'

/** How the seat's latest gate call was signed. */
export interface Signature {
  round: number
  /** sig, msig, lsig, or pqsig with its scheme, e.g. "pqsig:f1". */
  kind: string
  /** The rekeyed signer recorded on the transaction (sgnr), or null when the account signed for itself. */
  signer: string | null
}

export type PqStatus =
  | 'native-falcon'
  | 'rekeyed-falcon'
  | 'rekeyed-classic'
  | 'rekeyed-unseen'
  | 'rekeyed-since'
  | 'classic'
  | 'unseen'

export interface Governor {
  seat: number
  address: string
  /** Last round this seat acted (the gate's `seen`), or null on a gate without it. */
  seen: number | null
  /** Current rekey target, or null. */
  authAddr: string | null
  signature: Signature | null
  pq: PqStatus
  /** Primary NFD name (filled in later; null when none or not yet read). */
  nfd?: string | null
}

const isFalcon = (kind: string) => kind === 'pqsig:f1'

/** The post-quantum status from the current rekey and the latest signature seen. */
export function pqStatus(authAddr: string | null, sig: Signature | null): PqStatus {
  if (!sig) return authAddr ? 'rekeyed-unseen' : 'unseen'
  if (authAddr) {
    if (sig.signer !== authAddr) return 'rekeyed-since'
    return isFalcon(sig.kind) ? 'rekeyed-falcon' : 'rekeyed-classic'
  }
  // Not rekeyed now, but the last signature came from a signer: rekeyed back to itself since.
  if (sig.signer) return 'rekeyed-since'
  return isFalcon(sig.kind) ? 'native-falcon' : 'classic'
}

export const pqLabel: Record<PqStatus, string> = {
  'native-falcon': 'Native Falcon',
  'rekeyed-falcon': 'Rekeyed to Falcon',
  'rekeyed-classic': 'Rekeyed to Ed25519',
  'rekeyed-unseen': 'Rekeyed, signer not seen yet',
  'rekeyed-since': 'Signer changed since its last signature',
  classic: 'Ed25519',
  unseen: 'No signature seen yet',
}

/** Post-quantum signed (green), classic (amber), or not known. */
export const pqTone = (s: PqStatus): 'good' | 'warn' | 'none' =>
  s === 'native-falcon' || s === 'rekeyed-falcon'
    ? 'good'
    : s === 'classic' || s === 'rekeyed-classic'
      ? 'warn'
      : 'none'

type M = Map<string, unknown>
const bytes = (v: unknown): Uint8Array | null => (v instanceof Uint8Array ? v : null)

/** How each sender in `senders` signed its top-level calls to `appId` (its creation included) in one raw msgpack block (the last one
 * in the block wins). */
export function blockSignatures(raw: Uint8Array, appId: number, senders: Set<string>): Map<string, Signature> {
  const top = decode(raw, { intMode: IntMode.MIXED, useMap: true }) as M
  const block = top.get('block') as M
  const round = Number(block.get('rnd') ?? 0)
  const out = new Map<string, Signature>()
  for (const s of (block.get('txns') as M[] | undefined) ?? []) {
    const txn = s.get('txn') as M | undefined
    const snd = bytes(txn?.get('snd'))
    if (!txn || !snd) continue
    const sender = address(snd)
    // A call names the app in the transaction; the creating call has 0 there and the new id in its apply data.
    const app = Number(txn.get('apid') ?? 0) || Number(s.get('apid') ?? 0)
    if (!senders.has(sender) || app !== appId) continue
    const pq = s.get('pqsig') as M | undefined
    const kind = pq
      ? `pqsig:${new TextDecoder().decode(bytes(pq.get('sch')) ?? new Uint8Array())}`
      : s.has('msig')
        ? 'msig'
        : s.has('lsig')
          ? 'lsig'
          : 'sig'
    const sgnr = bytes(s.get('sgnr'))
    out.set(sender, { round, kind, signer: sgnr ? address(sgnr) : null })
  }
  return out
}

/** What the governors panel reads; tests replay captured private-ledger answers. */
export interface GovSource {
  round(): Promise<number>
  app(id: number): Promise<AppParams>
  authAddr(addr: string): Promise<string | null>
  /** Rounds where the app's state changed, newest first, at most `limit`; [] when the algod has no time travel. */
  recentRounds(appId: number, limit: number): Promise<number[]>
  /** One block as msgpack. */
  block(round: number): Promise<Uint8Array>
}

export function liveGovSource(base = cfg.algod): GovSource {
  return {
    round: async () => (await getJson<{ 'last-round': number }>(base, '/v2/status'))['last-round'],
    app: async (id) => (await getJson<{ params: AppParams }>(base, `/v2/applications/${id}`)).params,
    authAddr: async (a) =>
      (await getJson<{ 'auth-addr'?: string }>(base, `/v2/accounts/${a}?exclude=all`))['auth-addr'] ?? null,
    recentRounds: async (appId, limit) => {
      try {
        const r = await getJson<{ versions: { round: number }[] }>(
          base,
          `/v2/applications/${appId}/versions?order=desc&limit=${limit}`,
        )
        return r.versions.map((v) => v.round)
      } catch (e) {
        if (e instanceof HttpError && (e.status === 403 || e.status === 404)) return []
        throw e
      }
    },
    block: async (round) => {
      const r = await fetch(`${base}/v2/blocks/${round}?format=msgpack`, { headers: { accept: 'application/msgpack' } })
      if (!r.ok) throw new HttpError(r.status, `/v2/blocks/${round}`)
      return new Uint8Array(await r.arrayBuffer())
    },
  }
}

/** Blocks read per seat-less search (gates without `seen`): the newest state changes only. */
export const SCAN_LIMIT = 40

/** Every admin seat with its last activity and post-quantum status, at `round`. */
export async function readGovernors(src: GovSource, gateId: number): Promise<{ round: number; governors: Governor[] }> {
  const [round, params] = await Promise.all([src.round(), src.app(gateId)])
  const s = decodeGlobal(params)
  const seats = s.seats
  const auth = await Promise.all(seats.map((a) => src.authAddr(a).catch(() => null)))
  const sigs = new Map<string, Signature>()
  const want = new Set(seats)
  const read = async (round: number) => {
    for (const [a, sig] of blockSignatures(await src.block(round), gateId, want)) if (!sigs.has(a)) sigs.set(a, sig)
  }
  // Gates with `seen`: the block of each seat's last action holds its call. A seat may also act in an
  // event-only call (checkIn on an unchanged round); the seen block is read either way.
  const seenRounds = [...new Set((s.seen ?? []).map(Number).filter((r) => r > 0))].sort((a, b) => b - a)
  for (const r of seenRounds) await read(r)
  // Seats still without a signature: newest state changes first, until each is found or the limit is reached.
  if (seats.some((a) => !sigs.has(a))) {
    for (const r of await src.recentRounds(gateId, SCAN_LIMIT)) {
      if (seats.every((a) => sigs.has(a))) break
      if (!seenRounds.includes(r)) await read(r)
    }
  }
  const governors = seats.map((a, i): Governor => {
    const signature = sigs.get(a) ?? null
    const seen = s.seen ? Number(s.seen[i] ?? 0n) || null : null
    return { seat: i, address: a, seen, authAddr: auth[i] ?? null, signature, pq: pqStatus(auth[i] ?? null, signature) }
  })
  return { round, governors }
}
