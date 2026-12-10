// Byte layouts the Validator view reads and writes: delegation grants, gate permits and receipts, the calendar box,
// the Réti validator record and the grant scope. Offsets follow contract/updater.algo.ts, calendar.algo.ts and
// delegation/registry.algo.ts of the release, and lib/booking.sh / lib/delegation.sh, which read the same boxes.
// No algosdk here: the find path stays light. Hashes from @noble/hashes, base32 from @scure/base.
import { sha256, sha512_256 } from '@noble/hashes/sha2.js'
import { base32nopad } from '@scure/base'
import { address } from '../chain'

export const enc = (s: string): Uint8Array => new TextEncoder().encode(s)

export function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export function word(n: number | bigint): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(n))
  return b
}

export function u64(b: Uint8Array, at = 0): bigint {
  return new DataView(b.buffer, b.byteOffset + at, 8).getBigUint64(0)
}

export const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i])

/** Unsigned byte order, the order the contract requires for members (BigUint comparison of equal-length keys). */
export function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0)
  return a.length - b.length
}

/** The 32-byte public key of an Algorand address (checksum verified). */
export function publicKey(addr: string): Uint8Array {
  if (!/^[A-Z2-7]{58}$/.test(addr)) throw new Error(`not an Algorand address: ${addr}`)
  const raw = base32nopad.decode(addr)
  const key = raw.slice(0, 32)
  if (address(key) !== addr) throw new Error(`bad checksum: ${addr}`)
  return key
}

/** An application's account key: SHA-512/256("appID" ‖ id). Réti pool members are pool application accounts. */
export const appKey = (id: number | bigint): Uint8Array => sha512_256(cat(enc('appID'), word(id)))

/** Concatenated members in the contract's order. */
export function sortedMembers(keys: Uint8Array[]): Uint8Array[] {
  return [...keys].sort(compareBytes)
}

// ---- grant scope (lib/delegation.sh discover_delegation_scope, updater.algo.ts scope()) ----

/** Permit key of a native node: "n" ‖ sha256(sorted members). */
export const nativeKey = (members: Uint8Array[]): Uint8Array => cat(enc('n'), sha256(cat(...sortedMembers(members))))
/** Permit key of a Réti node: "r" ‖ validator ‖ node. */
export const retiKey = (validator: number | bigint, node: number | bigint): Uint8Array =>
  cat(enc('r'), word(validator), word(node))
/** The booking receipt next to a permit: "b" ‖ permit key. */
export const receiptKey = (key: Uint8Array): Uint8Array => cat(enc('b'), key)
export const releaseKey = (target: Uint8Array): Uint8Array => cat(enc('t'), target)
export const holdKey = (target: Uint8Array): Uint8Array => cat(enc('H'), target)
export const calendarKey = enc('calendar')

export function scope(gate: number | bigint, mapping: Uint8Array): Uint8Array {
  return sha256(cat(enc('NodeUp/v1'), word(gate), mapping))
}
export const nativeScope = (gate: number | bigint, members: Uint8Array[]): Uint8Array => scope(gate, nativeKey(members))
/** Réti scope binds the key, the node's three pool slots and the hash of its sorted pool accounts. */
export const retiScope = (
  gate: number | bigint,
  validator: number | bigint,
  node: number | bigint,
  slots: Uint8Array,
) => scope(gate, cat(retiKey(validator, node), slots, sha256(cat(...retiMembers(slots)))))

/** Pool application accounts of a node's slots, sorted (updater.algo.ts retiMembers). */
export function retiMembers(slots: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  for (let i = 0; i < 3; i++) {
    const pool = u64(slots, i * 8)
    if (pool !== 0n) out.push(appKey(pool))
  }
  return sortedMembers(out)
}

// ---- delegation registry grant: A ‖ B ‖ scope ‖ expiry ‖ active (105 bytes; 1 byte for a consumed marker) ----

export interface Grant {
  id: Uint8Array
  owner: string
  delegate: string
  scope: Uint8Array
  expiry: bigint
  active: boolean
}

export function decodeGrant(id: Uint8Array, v: Uint8Array): Grant | null {
  if (v.length !== 105) return null
  return {
    id,
    owner: address(v.slice(0, 32)),
    delegate: address(v.slice(32, 64)),
    scope: v.slice(64, 96),
    expiry: u64(v, 96),
    active: v[104] === 1,
  }
}

// ---- gate permit (writePermit) and receipt (window) ----

export interface Permit {
  target: Uint8Array
  approvalId: Uint8Array
  manifest: Uint8Array
  until: bigint
  cycle: bigint
  /** sha256 of the sorted members the window was booked for. */
  membersHash: Uint8Array
  start: bigint
  end: bigint
  /** Millionths of online stake; above 1,000,000 marks a small-validator start (1,000,000 + threshold). */
  weight: bigint
  delegate: string
  grants: Uint8Array[]
  /** Réti only. */
  slots?: Uint8Array
  owner?: string
}

export const smallMarker = 1_000_000n

/** Native permit: 200 + 32 × members bytes. Réti permit: 288 bytes. */
export function decodePermit(v: Uint8Array, reti: boolean): Permit | null {
  if (reti ? v.length !== 288 : v.length < 232 || (v.length - 200) % 32 !== 0) return null
  const base = {
    target: v.slice(0, 32),
    approvalId: v.slice(32, 64),
    manifest: v.slice(64, 96),
    until: u64(v, 96),
    cycle: u64(v, 104),
    membersHash: v.slice(112, 144),
    start: u64(v, 144),
    end: u64(v, 152),
    weight: u64(v, 160),
  }
  if (reti)
    return {
      ...base,
      slots: v.slice(168, 192),
      owner: address(v.slice(192, 224)),
      delegate: address(v.slice(224, 256)),
      grants: [v.slice(256, 288)],
    }
  const grants: Uint8Array[] = []
  for (let at = 200; at < v.length; at += 32) grants.push(v.slice(at, at + 32))
  return { ...base, delegate: address(v.slice(168, 200)), grants }
}

export interface Receipt {
  start: bigint
  weight: bigint
}
export const decodeReceipt = (v: Uint8Array): Receipt | null =>
  v.length === 16 ? { start: u64(v, 0), weight: u64(v, 8) } : null

/**
 * Storage deposit for a new permit: 2,500 + 400 × (key + value) microAlgos (writePermit). Native: key 33, value
 * 200 + 32 × members. Réti: key 17, value 288 (124,500).
 */
export function permitDeposit(kind: 'native' | 'reti', members: number): number {
  return kind === 'reti' ? 2500 + 400 * (17 + 288) : 2500 + 400 * (33 + 200 + 32 * members)
}

/** The CLI's flat application-call fee: 257 minimum fees (inner registry calls and opcode budget top-ups). */
export const bookingFeeFactor = 257

// ---- calendar box: 25 rows × 128 bytes (calendar.algo.ts) ----
// row: hour tag, stake total, twelve five-minute bucket totals (millionths), small-start count, small-minute mask.

export interface CalendarHour {
  /** UNIX hour number (seconds / 3600). */
  hour: number
  /** Millionths of online stake reserved by larger validators (cap 100,000). */
  reserved: number
  buckets: number[]
  /** Small-validator starts in this hour. */
  starts: number
  /** UTC minutes already taken by small starts. */
  minutes: number[]
}

export const calendarRows = 25
export const calendarBytes = calendarRows * 128

/** Hours from the current one through the next 24, with what the calendar holds for each (empty when untagged). */
export function decodeCalendar(table: Uint8Array | null, nowSeconds: number): CalendarHour[] {
  const current = Math.floor(nowSeconds / 3600)
  const out: CalendarHour[] = []
  for (let hour = current; hour <= current + 24; hour++) {
    const at = (hour % calendarRows) * 128
    const live = table !== null && table.length === calendarBytes && u64(table, at) === BigInt(hour)
    if (!live || !table) {
      out.push({ hour, reserved: 0, buckets: Array(12).fill(0), starts: 0, minutes: [] })
      continue
    }
    const mask = u64(table, at + 120)
    const minutes: number[] = []
    // getbit/setbit on a uint64: bit 0 is the lowest-order bit.
    for (let m = 0; m < 60; m++) if ((mask >> BigInt(m)) & 1n) minutes.push(m)
    out.push({
      hour,
      reserved: Number(u64(table, at + 8)),
      buckets: Array.from({ length: 12 }, (_, i) => Number(u64(table, at + 16 + i * 8))),
      starts: Number(u64(table, at + 112)),
      minutes,
    })
  }
  return out
}

// ---- Réti validator record: box "v" ‖ id on the Réti registry. id ‖ owner ‖ manager … ‖ 8 × (3 × pool app id) ----

export interface RetiValidator {
  id: bigint
  owner: string
  manager: string
  /** Node n (1..8) at index n-1: its three pool slots, 24 bytes. */
  nodes: Uint8Array[]
}

export const retiValidatorKey = (id: number | bigint): Uint8Array => cat(enc('v'), word(id))

export function decodeRetiValidator(v: Uint8Array, id: number | bigint): RetiValidator | null {
  if (v.length < 232 || u64(v, 0) !== BigInt(id)) return null
  const tail = v.length - 192
  return {
    id: BigInt(id),
    owner: address(v.slice(8, 40)),
    manager: address(v.slice(40, 72)),
    nodes: Array.from({ length: 8 }, (_, i) => v.slice(tail + i * 24, tail + i * 24 + 24)),
  }
}

export const slotPools = (slots: Uint8Array): bigint[] => [0, 1, 2].map((i) => u64(slots, i * 8))

// ---- hold table (new contract): box "H" ‖ target, 40-byte entries of address ‖ until round ----

export function activeHolds(v: Uint8Array | null, round: number): { holder: string; until: bigint }[] {
  const out: { holder: string; until: bigint }[] = []
  if (!v) return out
  for (let at = 0; at + 40 <= v.length; at += 40) {
    const until = u64(v, at + 32)
    if (until > BigInt(round)) out.push({ holder: address(v.slice(at, at + 32)), until })
  }
  return out
}
