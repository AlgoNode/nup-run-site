// The public delegation request: the CLI's saved JSON file (lib/delegation.sh prepare_delegation), the escrow
// parameters it fixes and the registry's grant record. Every byte here matches compile_delegation and the registry's
// settle check (contract/delegation/registry.algo.ts); the release's v0.5.0 request is the test vector.
import { sha256, sha512_256 } from '@noble/hashes/sha2.js'
import algosdk from 'algosdk'
import pins from '../generated/delegation-pins.json'
import { concat, itob, utf8 } from '../tx'

export interface DelegationRequest {
  /** 1: the immutable v0.5.0 registry (settles until expiry); 2: settles until `settle_by`. */
  version: 1 | 2
  owner: string
  delegate: string
  registry: number
  expiry: number
  scope: string
  /** 0 grant, 1 revocation (scope = the grant's escrow key, owner = delegate). */
  kind: 0 | 1
  genesis: string
  nonce: string
  start: number
  min_fee: number
  amount: number
  settle_by?: number
  escrow?: string
}

/** Settlement window after the request's start round (new registry). */
export const SETTLE_WINDOW = 1200
export const storage = (kind: 0 | 1): number => 2500 + 400 * (32 + (kind === 0 ? 105 : 1))
/** The exact payment A makes: B's minimum balance, the box deposit, settlement fees and, for a grant, a fee reserve. */
export const quote = (kind: 0 | 1, minFee: number): number =>
  100000 + storage(kind) + 16 * minFee + (kind === 0 ? 12 * 259 * minFee : 0)
export const lastSettleRound = (r: DelegationRequest): number => r.settle_by ?? r.expiry

const HEX64 = /^[0-9a-f]{64}$/
const ADDR = /^[A-Z2-7]{58}$/
const isRound = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 1e15

export const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
export const fromHex = (s: string): Uint8Array => Uint8Array.from(s.match(/../g) ?? [], (h) => Number.parseInt(h, 16))
const fromB64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

/** The 32-byte public key of a checksummed, non-zero address (delegation_key). */
export function keyOf(address: string): Uint8Array {
  if (!ADDR.test(address) || !algosdk.isValidAddress(address)) throw new Error(`invalid address ${address}`)
  const key = algosdk.decodeAddress(address).publicKey
  if (key.every((b) => b === 0)) throw new Error('the zero address cannot take part in a delegation')
  return key
}
export const addressOf = (key: Uint8Array): string => algosdk.encodeAddress(key)

/** The registry's application address (box deposit receiver). */
export const registryAddress = (id: number): string => algosdk.getApplicationAddress(id).toString()

/** Checks a request the way compile_delegation and prepare_delegation do; throws with the reason. */
export function check(r: DelegationRequest): DelegationRequest {
  const bad = (why: string): never => {
    throw new Error(`invalid delegation request: ${why}`)
  }
  if (r.version !== 1 && r.version !== 2) bad('unknown version')
  keyOf(r.owner)
  keyOf(r.delegate)
  if (!/^[A-Za-z0-9+/]{43}=$/.test(r.genesis)) bad('genesis')
  if (!isRound(r.registry) || !isRound(r.expiry) || !isRound(r.start)) bad('registry, expiry or start')
  if (r.kind !== 0 && r.kind !== 1) bad('kind')
  if (r.kind === 1 && r.owner !== r.delegate) bad('a revocation pays back to its owner')
  if (!HEX64.test(r.scope) || !HEX64.test(r.nonce)) bad('scope or nonce')
  if (!Number.isInteger(r.min_fee) || r.min_fee < 1 || r.min_fee > 1_000_000) bad('min_fee')
  if (r.amount !== quote(r.kind, r.min_fee)) bad('amount differs from the quote')
  if (r.version === 1 && 'settle_by' in r) bad('version 1 has no settle_by')
  if (r.version === 2 && !(r.settle_by === Math.min(r.expiry, r.start + SETTLE_WINDOW) && r.start < r.settle_by))
    bad('settle_by')
  if (r.escrow !== undefined && !algosdk.isValidAddress(r.escrow)) bad('escrow')
  return r
}

/** kind ‖ scope ‖ nonce, plus the grant expiry for version 2 (73 bytes, what the registry hashes). */
export function payload(r: DelegationRequest): Uint8Array {
  const head = concat([Uint8Array.of(r.kind), fromHex(r.scope), fromHex(r.nonce)])
  return r.version === 2 ? concat([head, itob(r.expiry)]) : head
}

/** The escrow's 112-byte TMPL_GRANT: A ‖ B ‖ registry ‖ last settlement round ‖ sha256(genesis ‖ payload). */
export function params(r: DelegationRequest): Uint8Array {
  return concat([
    keyOf(r.owner),
    keyOf(r.delegate),
    itob(r.registry),
    itob(lastSettleRound(r)),
    sha256(concat([fromB64(r.genesis), payload(r)])),
  ])
}

/** The file bytes the CLI writes (jq: two-space indent, this key order, escrow last, trailing newline). */
export function serialize(r: DelegationRequest): string {
  const { version, owner, delegate, registry, expiry, scope, kind, genesis, nonce, start, min_fee, amount } = r
  const out: Record<string, unknown> = { version, owner, delegate, registry, expiry, scope, kind, genesis, nonce }
  Object.assign(out, { start, min_fee, amount })
  if (r.version === 2) out.settle_by = r.settle_by
  if (r.escrow) out.escrow = r.escrow
  return `${JSON.stringify(out, null, 2)}\n`
}

export function parse(text: string): DelegationRequest {
  const r = JSON.parse(text) as DelegationRequest
  if (typeof r !== 'object' || r === null) throw new Error('not a delegation request')
  return check(r)
}

export interface Terms {
  owner: string
  delegate: string
  registry: number
  expiry: number
  scope: string
  kind: 0 | 1
  genesis: string
  start: number
  minFee: number
  version: 1 | 2
}

/** A fresh request (without escrow) for one random nonce; prepare_delegation's candidate. */
export function candidate(t: Terms, nonce: Uint8Array = crypto.getRandomValues(new Uint8Array(32))): DelegationRequest {
  const r: DelegationRequest = {
    version: t.version,
    owner: t.owner,
    delegate: t.delegate,
    registry: t.registry,
    expiry: t.expiry,
    scope: t.scope,
    kind: t.kind,
    genesis: t.genesis,
    nonce: hexOf(nonce),
    start: t.start,
    min_fee: t.minFee,
    amount: quote(t.kind, t.minFee),
  }
  if (t.version === 2) r.settle_by = Math.min(t.expiry, t.start + SETTLE_WINDOW)
  return check(r)
}

/** Request version for the registry's program (delegation_registry): pinned current → 2, pinned v0.5.0 → 1. */
export function registryVersion(approval: Uint8Array, clear: Uint8Array): 1 | 2 {
  const a = hexOf(sha256(approval))
  if (hexOf(sha256(clear)) !== pins['clear-state-program']) throw new Error('unrecognized delegation registry program')
  if (a === pins['approval-program']) return 2
  if (a === pins['v0.5.0-approval-program']) return 1
  throw new Error('unrecognized delegation registry program')
}

/** The CLI's per-owner file name: delegation-sha256(scope ‖ owner key).json. Revocations: revoke-<grant key>.json. */
export function fileName(r: DelegationRequest): string {
  if (r.kind === 1) return `revoke-${r.scope}.json`
  return `delegation-${hexOf(sha256(concat([fromHex(r.scope), keyOf(r.owner)])))}.json`
}

export interface Grant {
  owner: string
  delegate: string
  scope: string
  expiry: number
  active: boolean
}
/** The registry's 105-byte grant box: A ‖ B ‖ scope ‖ expiry ‖ status (1 active, 0 revoked). */
export function decodeGrant(v: Uint8Array): Grant {
  if (v.length !== 105 || (v[104] ?? 2) > 1) throw new Error('invalid grant record')
  return {
    owner: addressOf(v.slice(0, 32)),
    delegate: addressOf(v.slice(32, 64)),
    scope: hexOf(v.slice(64, 96)),
    expiry: Number(new DataView(v.buffer, v.byteOffset + 96, 8).getBigUint64(0)),
    active: v[104] === 1,
  }
}

// Authorization scope (discover_delegation_scope): sha256("NodeUp/v1" ‖ gate ‖ mapping).
const sortKeys = (keys: Uint8Array[]): Uint8Array[] =>
  [...keys].sort((a, b) => {
    for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0)
    return 0
  })
const membersHash = (keys: Uint8Array[]): Uint8Array => sha256(concat(sortKeys(keys)))
const scopeOf = (gate: number, mapping: Uint8Array): string =>
  hexOf(sha256(concat([utf8('NodeUp/v1'), itob(gate), mapping])))

/** A native node: every participating account whose keys the node holds (owner A is one of them). */
export function nativeScope(gate: number, members: string[]): string {
  if (!members.length) throw new Error('a native node needs at least one participating account')
  return scopeOf(gate, concat([Uint8Array.of(0x6e), membersHash([...new Set(members)].map(keyOf))]))
}

/** Pool application account key (sha512_256("appID" ‖ id)). */
const poolKey = (slot: Uint8Array): Uint8Array => sha512_256(concat([utf8('appID'), slot]))

export interface RetiNode {
  owner: string
  /** The node's three pool slots, big-endian app IDs, zero for empty. */
  slots: Uint8Array
  pools: number[]
  scope: string
}
/** A Réti node from the validator's registry box ("v" ‖ id): owner and the node's pool assignment. */
export function retiNode(gate: number, validator: number, node: number, record: Uint8Array): RetiNode {
  if (record.length < 232 || hexOf(record.slice(0, 8)) !== hexOf(itob(validator)))
    throw new Error('invalid Réti validator record')
  if (node < 1 || node > 8) throw new Error('Réti node numbers are 1 to 8')
  const owner = record.slice(8, 40)
  if (owner.every((b) => b === 0)) throw new Error('Réti validator has no owner')
  const at = record.length - 192 + (node - 1) * 24
  const slots = record.slice(at, at + 24)
  const pools: number[] = []
  const keys: Uint8Array[] = []
  for (let i = 0; i < 24; i += 8) {
    const slot = slots.slice(i, i + 8)
    if (slot.every((b) => b === 0)) continue
    pools.push(Number(new DataView(slot.buffer).getBigUint64(0)))
    keys.push(poolKey(slot))
  }
  if (!keys.length) throw new Error(`Réti validator ${validator} node ${node} has no pools`)
  const mapping = concat([Uint8Array.of(0x72), itob(validator), itob(node), slots, membersHash(keys)])
  return { owner: addressOf(owner), slots, pools, scope: scopeOf(gate, mapping) }
}
