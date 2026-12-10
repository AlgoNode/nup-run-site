// The gate as the signed NodeUp release describes it: its ARC-56 interface and the program pins.
// build.sh copies both from the verified release archive into src/generated/ before the build.

import { base32nopad } from '@scure/base'
import { type AppParams, address, b64, hex, sha256, u64 } from './chain'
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
  const family = (prefix: string, i: number) => {
    const k = new Uint8Array(9)
    k[0] = prefix.charCodeAt(0)
    new DataView(k.buffer).setBigUint64(1, BigInt(i))
    return raw.get(btoa(String.fromCharCode(...k)))
  }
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

// Boxes (contract/updater.algo.ts): "t" ‖ target → approval txid ‖ manifest; "H" ‖ target → 40-byte entries
// (address ‖ until round), never removed, an ended hold has until ≤ the round it ended; "calendar" → 25 hour rows.
export interface ReleaseBox {
  target: Uint8Array
  /** Transaction id (base32) of the approveRelease call that decided it. */
  approvalTx: string
  manifest: Uint8Array
}

export function decodeReleaseBox(name: Uint8Array, value: Uint8Array): ReleaseBox | null {
  if (name.length !== 33 || name[0] !== 0x74 || value.length !== 64) return null
  return { target: name.slice(1), approvalTx: base32nopad.encode(value.slice(0, 32)), manifest: value.slice(32) }
}

export interface HoldEntry {
  address: string
  until: bigint
}

export function decodeHoldTable(value: Uint8Array): HoldEntry[] {
  const out: HoldEntry[] = []
  for (let at = 0; at + 40 <= value.length; at += 40)
    out.push({ address: address(value.slice(at, at + 32)), until: u64(value, at + 32) })
  return out
}

/** One calendar hour: UTC hour number, booked stake in millionths of online stake (100,000 fills the hour), small-validator starts. */
export interface CalendarHour {
  hour: number
  booked: number
  smallStarts: number
}

export function decodeCalendar(value: Uint8Array, nowSeconds: number): CalendarHour[] {
  const now = Math.floor(nowSeconds / 3600)
  const out: CalendarHour[] = []
  for (let at = 0; at + 128 <= value.length; at += 128) {
    const hour = Number(u64(value, at))
    if (hour >= now) out.push({ hour, booked: Number(u64(value, at + 8)), smallStarts: Number(u64(value, at + 112)) })
  }
  return out.sort((a, b) => a.hour - b.hour)
}
