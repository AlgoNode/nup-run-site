// The gate as the signed NodeUp release describes it: its ARC-56 interface and the program pins.
// build.sh copies both from the verified release archive into src/generated/ before the build.

import { base32nopad } from '@scure/base'
import { type AppParams, address, b64, concat, hex, itob, sha256, toB64, u64, utf8 } from './chain'
import pins from './generated/contract-pins.json'
import arc56 from './generated/Updater.arc56.json'

export type Program =
  | { kind: 'current'; hash: string }
  | { kind: 'older'; hash: string; name: string }
  | { kind: 'unknown'; hash: string }

/** Which program the gate runs. Only the release's current program is driven through its ARC-56. */
export async function detectProgram(params: AppParams): Promise<Program> {
  const hash = hex(await sha256(b64(params['approval-program'])))
  const table = pins as Record<string, string>
  if (hash === table['approval-program']) return { kind: 'current', hash }
  const older = Object.entries(table).find(([k, v]) => v === hash && k.endsWith('-approval-program'))
  return older ? { kind: 'older', hash, name: older[0].replace(/-approval-program$/, '') } : { kind: 'unknown', hash }
}

export interface GateState {
  named: Record<string, bigint | Uint8Array>
  seats: string[]
  ballots: (Uint8Array | null)[]
  autoAttesters: string[]
  seen: bigint[] | null
  holds: Map<string, { target: Uint8Array; until: bigint }>
  /** Pending upgrade decisions upg0 (the gate), upg1 (its registry), upg2 (renounce); null where none. */
  upgrades: (PendingUpgrade | null)[]
  raw: Map<string, Uint8Array | bigint>
}

// ---- pending upgrade decisions (contract/upgrade.algo.ts): one 116-byte global per target ----
// approval hash (32) | clear hash (32) | source commit (32) | extra pages | global uints | global byte slices |
// format | ready time (8) | epoch (8). Hashes are SHA-512/256 over the program's 4,096-byte pages, not the
// SHA-256 the release pins use.

export const upgradeTargets = ['the gate', 'its delegation registry', 'renounce upgrades'] as const

export interface PendingUpgrade {
  target: number
  approval: Uint8Array
  clear: Uint8Array
  commit: Uint8Array
  pages: number
  uints: number
  slices: number
  format: number
  /** UNIX seconds from which anyone can carry it out, for 30 days. */
  ready: bigint
  /** The key epoch it was approved under; a later epoch voids it. */
  epoch: bigint
}

/** Seconds after the ready time during which an approved upgrade can be carried out. */
export const upgradeWindow = 2_592_000n

export function decodeUpgrade(target: number, v: Uint8Array): PendingUpgrade | null {
  if (v.length !== 116) return null
  return {
    target,
    approval: v.slice(0, 32),
    clear: v.slice(32, 64),
    commit: v.slice(64, 96),
    pages: v[96] ?? 0,
    uints: v[97] ?? 0,
    slices: v[98] ?? 0,
    format: v[99] ?? 0,
    ready: u64(v, 100),
    epoch: u64(v, 108),
  }
}

type Arc56State = { state: { keys: { global: Record<string, { key: string }> } } }
const namedKeys = (arc56 as unknown as Arc56State).state.keys.global

/** Decodes the gate's global state: named keys from the ARC-56, then the per-seat and per-key families. */
/** `arc` is the ARC-56 whose named keys to read (the release's by default; tests pass the next contract's). */
export function decodeGlobal(params: AppParams, arc?: unknown): GateState {
  const keys = arc ? (arc as Arc56State).state.keys.global : namedKeys
  const raw = new Map<string, Uint8Array | bigint>()
  for (const { key, value } of params['global-state'] ?? []) {
    raw.set(key, value.type === 2 ? BigInt(value.uint) : b64(value.bytes))
  }
  const named: GateState['named'] = {}
  for (const [name, { key }] of Object.entries(keys)) {
    const v = raw.get(key)
    if (v !== undefined) named[name] = v
  }
  const family = (prefix: string, i: number) => raw.get(toB64(concat([utf8(prefix), itob(i)])))
  const seatCount = Number(named.seats ?? 0n)
  const seats: string[] = []
  const ballots: (Uint8Array | null)[] = []
  for (let i = 0; i < seatCount; i++) {
    const a = family('a', i)
    seats.push(a instanceof Uint8Array ? address(a) : '?')
    const v = family('v', i)
    ballots.push(v instanceof Uint8Array ? v : null)
  }
  const autoAttesters: string[] = []
  for (let i = 0; i < 5; i++) {
    const u = family('u', i)
    if (u instanceof Uint8Array) autoAttesters.push(address(u))
  }
  const seenBytes = named.seen
  const seen =
    seenBytes instanceof Uint8Array ? Array.from({ length: seatCount }, (_, i) => u64(seenBytes, i * 8)) : null
  const holds = new Map<string, { target: Uint8Array; until: bigint }>()
  for (const [key, v] of raw) {
    const k = b64(key)
    if (k.length === 33 && k[0] === 0x68 && v instanceof Uint8Array && v.length === 40) {
      holds.set(address(k.slice(1)), { target: v.slice(0, 32), until: u64(v, 32) })
    }
  }
  const upgrades = [0, 1, 2].map((t) => {
    const v = raw.get(toB64(utf8(`upg${t}`)))
    return v instanceof Uint8Array ? decodeUpgrade(t, v) : null
  })
  return { named, seats, ballots, autoAttesters, seen, holds, upgrades, raw }
}

export function guardian(s: GateState): string | null {
  const g = s.named.guardian
  return g instanceof Uint8Array ? address(g) : null
}

export function num(s: GateState, name: string): bigint | null {
  const v = s.named[name]
  return typeof v === 'bigint' ? v : null
}

/** A seat's ballot: the SHA-256 of (selector ‖ sequence ‖ payload); a reject is "-" before the approveRelease ballot. */
export interface Ballot {
  kind: 'approve' | 'reject'
  hash: string
}

export function ballot(v: Uint8Array | null | undefined): Ballot | null {
  if (!v) return null
  if (v.length === 33 && v[0] === 0x2d) return { kind: 'reject', hash: hex(v.slice(1)) }
  return { kind: 'approve', hash: hex(v) }
}

/** Gate methods the release's ARC-56 describes; new-contract features render only when theirs are present. */
const methodNames = new Set((arc56 as unknown as { methods: { name: string }[] }).methods.map((m) => m.name))
export const hasMethod = (name: string): boolean => methodNames.has(name)

// Boxes (contract/updater.algo.ts, calendar.algo.ts): "t" ‖ target → the approved release; "H" ‖ target → 40-byte
// entries (address ‖ until round), never removed, an ended hold has until ≤ the round it ended; "e" ‖ target → the
// early record; "calendar" → 25 hour rows. lib/booking.sh and lib/releases.sh read the same boxes.
export const releaseKey = (target: Uint8Array): Uint8Array => concat([utf8('t'), target])
export const holdKey = (target: Uint8Array): Uint8Array => concat([utf8('H'), target])
export const earlyKey = (target: Uint8Array): Uint8Array => concat([utf8('e'), target])
export const calendarKey = utf8('calendar')

// ---- release flags (GOVERNANCE.md "Flags and platform masks") ----
// Whoever creates a proposal sets them; they are part of its box name, of every approve and reject ballot, and of the
// approved release. Bits 3 to 7 are 0; binary-only needs critical, so 4 and 6 are invalid.
export const CRITICAL = 1
export const CONSENSUS = 2
export const BINARY_ONLY = 4

export const validFlags = (f: number): boolean => Number.isInteger(f) && f >= 0 && f <= 7 && f !== 4 && f !== 6

/** The flags as the page names them, e.g. ["critical", "consensus upgrade"]. */
export function flagNames(f: number): string[] {
  const out: string[] = []
  if (f & CRITICAL) out.push('critical')
  if (f & CONSENSUS) out.push('consensus upgrade')
  if (f & BINARY_ONLY) out.push('binary-only release, source code delayed')
  return out
}
export const flagText = (f: number | null): string => (f === null ? '' : flagNames(f).join(', ') || 'no flags')

// Release proposals: "p" ‖ manifest digest ‖ flags byte → itob(major) ‖ itob(minor) ‖ itob(patch) ‖ 1 to 8 raw
// algod digests ‖ one 8-byte platform mask per digest. Written once, never changed or deleted; the same manifest may
// be proposed once per flags value. Programs before release tiers wrote "p" ‖ manifest → version ‖ digests (no flags,
// no masks); the name length tells the two apart (a value length cannot). lib/ledger.sh check_proposal reads the box.
export const proposalKey = (manifest: Uint8Array, flags: number): Uint8Array =>
  concat([utf8('p'), manifest, Uint8Array.of(flags)])

export interface ReleaseProposal {
  manifest: Uint8Array
  /** The proposal's release flags; null on a program before release tiers. */
  flags: number | null
  /** "major.minor.patch", as the node compares it with the manifest entry's version. */
  version: string
  digests: Uint8Array[]
  /** Platform mask per digest (bit i = platform_index i of release-sources.json); empty before release tiers. */
  masks: bigint[]
}

export function decodeProposal(name: Uint8Array, value: Uint8Array): ReleaseProposal | null {
  if (name[0] !== 0x70 || (name.length !== 33 && name.length !== 34)) return null
  const tiers = name.length === 34
  const n = (value.length - 24) / (tiers ? 40 : 32)
  if (!Number.isInteger(n) || n < 1 || n > 8) return null
  const flags = tiers ? (name[33] as number) : null
  if (flags !== null && flags > 7) return null
  const version = [0, 8, 16].map((at) => u64(value, at).toString()).join('.')
  const digests = Array.from({ length: n }, (_, i) => value.slice(24 + 32 * i, 56 + 32 * i))
  const masks = tiers ? Array.from({ length: n }, (_, i) => u64(value, 24 + 32 * n + 8 * i)) : []
  return { manifest: name.slice(1, 33), flags, version, digests, masks }
}

/** One proposal of a manifest: manifest digest and flags, as the gate keys it (hex ‖ ":" ‖ flags). */
export const bundleId = (manifest: Uint8Array | string, flags: number | null): string =>
  `${typeof manifest === 'string' ? manifest : hex(manifest)}:${flags ?? ''}`

/** Orders "major.minor.patch" strings newest first (numeric per part). */
export const newerFirst = (a: string, b: string): number => b.localeCompare(a, 'en', { numeric: true })

/** Rent of a new early record (e ‖ digest, 43 bytes), charged by a binary-only proposal, a hold or a first vouch. */
export const earlyRent = 2500 + 400 * 76

/**
 * Deposit the gate charges for a proposal of `count` digests (paid in the payment just before the call); a binary-only
 * proposal adds the early-record rent for each listed digest that has no early record yet (`newEarly`).
 */
export const proposalDeposit = (count: number, newEarly = 0): number =>
  2500 + 400 * (58 + 40 * count) + newEarly * earlyRent

export interface ReleaseBox {
  target: Uint8Array
  /** Transaction id of the approveRelease call that decided it: raw, and base32 as explorers show it. */
  approvalId: Uint8Array
  approvalTx: string
  manifest: Uint8Array
  /** Release tiers (97-byte box): the approved flags, version and the target's platform mask; null before. */
  flags: number | null
  version: string | null
  mask: bigint | null
}

export function decodeReleaseBox(name: Uint8Array, value: Uint8Array): ReleaseBox | null {
  if (name.length !== 33 || name[0] !== 0x74 || (value.length !== 64 && value.length !== 97)) return null
  const approvalId = value.slice(0, 32)
  const tiers = value.length === 97
  return {
    target: name.slice(1),
    approvalId,
    approvalTx: base32nopad.encode(approvalId),
    manifest: value.slice(32, 64),
    flags: tiers ? (value[64] as number) : null,
    version: tiers ? [65, 73, 81].map((at) => u64(value, at).toString()).join('.') : null,
    mask: tiers ? u64(value, 89) : null,
  }
}

// ---- early record "e" ‖ digest (43 bytes, never deleted): manifest of the first vouch (32) | its flags | vouch bits
// (bit i = automated attester slot i) | marks (bit 0 blocked, bit 1 binary-only) | attester generation (8) ----

export interface EarlyRecord {
  target: Uint8Array
  /** All zero for a record a block created before any vouch. */
  manifest: Uint8Array
  flags: number
  vouches: number[]
  blocked: boolean
  binaryOnly: boolean
  generation: bigint
}

export function decodeEarly(name: Uint8Array, value: Uint8Array): EarlyRecord | null {
  if (name.length !== 33 || name[0] !== 0x65 || value.length !== 43) return null
  const bits = value[33] as number
  const marks = value[34] as number
  return {
    target: name.slice(1),
    manifest: value.slice(0, 32),
    flags: value[32] as number,
    vouches: [0, 1, 2, 3, 4].filter((i) => (bits >> i) & 1),
    blocked: (marks & 1) !== 0,
    binaryOnly: (marks & 2) !== 0,
    generation: u64(value, 35),
  }
}

/** What the gate's approval() decides for an early booking of a release with no approval yet. */
export type EarlyState =
  | { kind: 'none' }
  | { kind: 'blocked'; binaryOnly: boolean }
  | { kind: 'open' | 'closed'; vouches: number; needed: number; reason?: string }

export function earlyState(r: EarlyRecord | null | undefined, early: bigint, generation: bigint): EarlyState {
  if (!r) return { kind: 'none' }
  if (r.blocked) return { kind: 'blocked', binaryOnly: r.binaryOnly }
  const vouches = r.generation === generation ? r.vouches.length : 0
  const needed = Number(early)
  if (early === 0n) return { kind: 'closed', vouches, needed, reason: 'the early path is off' }
  if (r.generation !== generation) return { kind: 'closed', vouches, needed, reason: 'new attester set' }
  return vouches >= needed
    ? { kind: 'open', vouches, needed }
    : { kind: 'closed', vouches, needed, reason: 'too few vouches' }
}

export interface HoldEntry {
  holder: string
  until: bigint
}

export function decodeHoldTable(value: Uint8Array): HoldEntry[] {
  const out: HoldEntry[] = []
  for (let at = 0; at + 40 <= value.length; at += 40)
    out.push({ holder: address(value.slice(at, at + 32)), until: u64(value, at + 32) })
  return out
}

/** Holds still running at `round`. */
export const activeHolds = (entries: HoldEntry[], round: number | bigint): HoldEntry[] =>
  entries.filter((h) => h.until > BigInt(round))

// ---- calendar box: 25 rows × 128 bytes, the row of hour h at h mod 25 ----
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
