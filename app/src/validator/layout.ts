// Byte layouts the Validator view reads and writes: delegation grants, gate permits and receipts, the Réti validator
// record and the grant scope; the gate's release, hold and calendar boxes are in contract.ts. Offsets follow
// contract/updater.algo.ts and delegation/registry.algo.ts of the release, and lib/booking.sh / lib/delegation.sh.
// No algosdk here: the find path stays light. Hashes from @noble/hashes, base32 from @scure/base.
import { sha256, sha512_256 } from '@noble/hashes/sha2.js'
import { base32nopad } from '@scure/base'
import { address, concat, hex, itob, u64, utf8 } from '../chain'
import registryPins from '../generated/delegation-pins.json'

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
export const appKey = (id: number | bigint): Uint8Array => sha512_256(concat([utf8('appID'), itob(id)]))

/** Concatenated members in the contract's order. */
export function sortedMembers(keys: Uint8Array[]): Uint8Array[] {
  return [...keys].sort(compareBytes)
}

// ---- grant scope (lib/delegation.sh discover_delegation_scope, updater.algo.ts scope()) ----

/** Permit key of a native node: "n" ‖ sha256(sorted members). */
export const nativeKey = (members: Uint8Array[]): Uint8Array =>
  concat([utf8('n'), sha256(concat(sortedMembers(members)))])
/** Permit key of a Réti node: "r" ‖ validator ‖ node. */
export const retiKey = (validator: number | bigint, node: number | bigint): Uint8Array =>
  concat([utf8('r'), itob(validator), itob(node)])
/** The booking receipt next to a permit: "b" ‖ permit key. */
export const receiptKey = (key: Uint8Array): Uint8Array => concat([utf8('b'), key])

export function scope(gate: number | bigint, mapping: Uint8Array): Uint8Array {
  return sha256(concat([utf8('NodeUp/v1'), itob(gate), mapping]))
}
export const nativeScope = (gate: number | bigint, members: Uint8Array[]): Uint8Array => scope(gate, nativeKey(members))
/** Réti scope binds the key, the node's three pool slots and the hash of its sorted pool accounts. */
export const retiScope = (
  gate: number | bigint,
  validator: number | bigint,
  node: number | bigint,
  slots: Uint8Array,
) => scope(gate, concat([retiKey(validator, node), slots, sha256(concat(retiMembers(slots)))]))

/** Pool application accounts of a node's slots, sorted (updater.algo.ts retiMembers). */
export function retiMembers(slots: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  for (let i = 0; i < 3; i++) {
    const pool = u64(slots, i * 8)
    if (pool !== 0n) out.push(appKey(pool))
  }
  return sortedMembers(out)
}

/** The delegation registry's program against the release pins (delegation_registry). */
export function registryProgram(approval: Uint8Array, clear: Uint8Array): 'current' | 'v0.5.0' | 'unknown' {
  const a = hex(sha256(approval))
  if (hex(sha256(clear)) !== registryPins['clear-state-program']) return 'unknown'
  if (a === registryPins['approval-program']) return 'current'
  if (a === registryPins['v0.5.0-approval-program']) return 'v0.5.0'
  return 'unknown'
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
  /** Release-tiers programs: 0 normal, 1 early, 2 binary-only with acknowledgement, 3 automatic; null before. */
  kind: number | null
  /** sha256 of the sorted members the window was booked for. */
  membersHash: Uint8Array
  start: bigint
  end: bigint
  /** Millionths of online stake; 1,000,000 marks a node under 30,000 ALGO, above it a small-validator start (1,000,000 + threshold). */
  weight: bigint
  delegate: string
  grants: Uint8Array[]
  /** Réti only. */
  slots?: Uint8Array
  owner?: string
}

export const smallMarker = 1_000_000n
/** What a booking holds in the calendar. The marker itself means under 30,000 ALGO online: it starts at once. */
export const weightText = (weight: bigint): string =>
  weight === smallMarker
    ? 'under 30,000 ALGO online, no stake reserved'
    : weight > smallMarker
      ? 'small-validator start'
      : `${(Number(weight) / 10_000).toFixed(2)}% of online stake reserved`

/**
 * Native permit: 200 + 32 × members bytes, Réti permit 288; release-tiers programs add the kind byte at 112 after the
 * head (201 + 32 × members, 289), so everything after it moves by one.
 */
export function decodePermit(v: Uint8Array, reti: boolean): Permit | null {
  const tiers = reti ? v.length === 289 : v.length >= 233 && (v.length - 201) % 32 === 0
  const old = reti ? v.length === 288 : v.length >= 232 && (v.length - 200) % 32 === 0
  if (!tiers && !old) return null
  const k = tiers ? 1 : 0
  const base = {
    target: v.slice(0, 32),
    approvalId: v.slice(32, 64),
    manifest: v.slice(64, 96),
    until: u64(v, 96),
    cycle: u64(v, 104),
    kind: tiers ? (v[112] as number) : null,
    membersHash: v.slice(112 + k, 144 + k),
    start: u64(v, 144 + k),
    end: u64(v, 152 + k),
    weight: u64(v, 160 + k),
  }
  if (reti)
    return {
      ...base,
      slots: v.slice(168 + k, 192 + k),
      owner: address(v.slice(192 + k, 224 + k)),
      delegate: address(v.slice(224 + k, 256 + k)),
      grants: [v.slice(256 + k, 288 + k)],
    }
  const grants: Uint8Array[] = []
  for (let at = 200 + k; at < v.length; at += 32) grants.push(v.slice(at, at + 32))
  return { ...base, delegate: address(v.slice(168 + k, 200 + k)), grants }
}

export const permitKinds = ['normal', 'early', 'binary-only (acknowledged)', 'automatic'] as const

// ---- level record l ‖ permit key (setLevel): level | platform bit | declined digest (32) | last
// automatic booking: approval txid (32), version (24), cycle (8), rebooks (1) | grants (32 each) ----

export const levelNames = ['manual', 'critical', 'critical and every release without a consensus upgrade', 'all']

export interface LevelRecord {
  level: number
  platform: number
  /** All zero when no binary is declined. */
  declined: Uint8Array
  lastApproval: Uint8Array
  lastVersion: string
  lastCycle: bigint
  rebooks: number
  grants: Uint8Array[]
}

export const levelKey = (key: Uint8Array): Uint8Array => concat([utf8('l'), key])

export function decodeLevel(v: Uint8Array): LevelRecord | null {
  if (v.length < 99 || (v.length - 99) % 32 !== 0) return null
  const grants: Uint8Array[] = []
  for (let at = 99; at < v.length; at += 32) grants.push(v.slice(at, at + 32))
  return {
    level: v[0] as number,
    platform: v[1] as number,
    declined: v.slice(2, 34),
    lastApproval: v.slice(34, 66),
    lastVersion: [66, 74, 82].map((at) => u64(v, at).toString()).join('.'),
    lastCycle: u64(v, 90),
    rebooks: v[98] as number,
    grants,
  }
}

export interface Receipt {
  start: bigint
  weight: bigint
  /** Format 4 and later (56 bytes): who paid the permit and receipt rent, and how much a cancel returns to them. */
  payer: string | null
  rent: number
}
/** Receipt b ‖ key: start ‖ weight (16 bytes, format 2 and 3), then payer ‖ box rent from format 4 on (56 bytes). */
export function decodeReceipt(v: Uint8Array): Receipt | null {
  if (v.length !== 16 && v.length !== 56) return null
  const long = v.length === 56
  return {
    start: u64(v, 0),
    weight: u64(v, 8),
    payer: long ? address(v.slice(16, 48)) : null,
    rent: long ? Number(u64(v, 48)) : 0,
  }
}

/** Box rent of a format 4 receipt's permit and receipt (updater.algo.ts prepay), returned on cancel. */
export const permitRent = (kind: 'native' | 'reti', members: number): number => {
  const key = kind === 'reti' ? 17 : 33
  const tail = kind === 'reti' ? 120 : 32 + 32 * members
  return 5000 + 400 * (2 * key + 226 + tail)
}

/**
 * Storage deposit of a first booking (updater.algo.ts prepay, format 4 and later): the permit and its 56-byte receipt
 * b ‖ key, 5,000 + 400 × (2 × key + 226 + tail) microAlgos (permitRent), plus the prepaid markers (markerRent), paid
 * while the receipt is absent. Native: key 33, tail delegate + 32 × members (169,500 for one member). Réti: key 17,
 * tail 120 (173,100). Format 3 charged 16,000 less (a 16-byte receipt). Programs before release tiers charged the
 * permit alone, while the permit was absent: 2,500 + 400 × (key + value), value 200 + 32 × members or 288.
 */
export function permitDeposit(kind: 'native' | 'reti', members: number, tiers = true): number {
  if (!tiers) return kind === 'reti' ? 2500 + 400 * (17 + 288) : 2500 + 400 * (33 + 200 + 32 * members)
  return permitRent(kind, members) + markerRent(kind, members)
}

/** Format 3 prepays one marker per native account (22,100) or one per Réti node (16,100) with the first booking. */
export const markerRent = (kind: 'native' | 'reti', members: number): number =>
  kind === 'reti' ? 16_100 : 22_100 * members

/** A format 3 calendar marker: m ‖ account for each native member, m ‖ permit key for a Réti node. */
export const markerKey = (name: Uint8Array): Uint8Array => concat([utf8('m'), name])

/** The marker boxes a booking, level or cancel of this node touches, in the CLI's order (members sorted). */
export const markerKeys = (kind: 'native' | 'reti', key: Uint8Array, members: Uint8Array[]): Uint8Array[] =>
  kind === 'reti' ? [markerKey(key)] : members.map(markerKey)

/** Up to three native markers ride in the call's own access list; four or five need a resources() transaction. */
export const inlineMarkers = 3

/** The CLI's flat application-call fee: 257 minimum fees (inner registry calls and opcode budget top-ups). */
export const bookingFeeFactor = 257

// ---- Réti validator record: box "v" ‖ id on the Réti registry. id ‖ owner ‖ manager … ‖ 8 × (3 × pool app id) ----

export interface RetiValidator {
  id: bigint
  owner: string
  manager: string
  /** Node n (1..8) at index n-1: its three pool slots, 24 bytes. */
  nodes: Uint8Array[]
}

export const retiValidatorKey = (id: number | bigint): Uint8Array => concat([utf8('v'), itob(id)])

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
