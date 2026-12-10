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
  raw: Map<string, Uint8Array | bigint>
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
  return { named, seats, ballots, autoAttesters, seen, holds, raw }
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

// Boxes (contract/updater.algo.ts, calendar.algo.ts): "t" ‖ target → approval txid ‖ manifest; "H" ‖ target → 40-byte
// entries (address ‖ until round), never removed, an ended hold has until ≤ the round it ended; "calendar" → 25 hour
// rows. lib/booking.sh reads the same boxes.
export const releaseKey = (target: Uint8Array): Uint8Array => concat([utf8('t'), target])
export const holdKey = (target: Uint8Array): Uint8Array => concat([utf8('H'), target])
export const calendarKey = utf8('calendar')
// Release proposals (gates with proposeRelease): "p" ‖ manifest digest → itob(major) ‖ itob(minor) ‖ itob(patch) ‖
// 1 to 8 raw algod digests. Written once, never changed or deleted. lib/ledger.sh check_proposal reads the same box.
export const proposalKey = (manifest: Uint8Array): Uint8Array => concat([utf8('p'), manifest])

export interface ReleaseProposal {
  manifest: Uint8Array
  /** "major.minor.patch", as the node compares it with the manifest entry's version. */
  version: string
  digests: Uint8Array[]
}

export function decodeProposal(name: Uint8Array, value: Uint8Array): ReleaseProposal | null {
  const n = (value.length - 24) / 32
  if (name.length !== 33 || name[0] !== 0x70 || !Number.isInteger(n) || n < 1 || n > 8) return null
  const version = [0, 8, 16].map((at) => u64(value, at).toString()).join('.')
  const digests = Array.from({ length: n }, (_, i) => value.slice(24 + 32 * i, 56 + 32 * i))
  return { manifest: name.slice(1), version, digests }
}

/** Orders "major.minor.patch" strings newest first (numeric per part). */
export const newerFirst = (a: string, b: string): number => b.localeCompare(a, 'en', { numeric: true })

/** Deposit the gate charges for a proposal of `count` digests (paid in the payment just before the call). */
export const proposalDeposit = (count: number): number => 2500 + 400 * (57 + 32 * count)

export interface ReleaseBox {
  target: Uint8Array
  /** Transaction id of the approveRelease call that decided it: raw, and base32 as explorers show it. */
  approvalId: Uint8Array
  approvalTx: string
  manifest: Uint8Array
}

export function decodeReleaseBox(name: Uint8Array, value: Uint8Array): ReleaseBox | null {
  if (name.length !== 33 || name[0] !== 0x74 || value.length !== 64) return null
  const approvalId = value.slice(0, 32)
  return { target: name.slice(1), approvalId, approvalTx: base32nopad.encode(approvalId), manifest: value.slice(32) }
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
