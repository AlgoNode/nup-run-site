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
