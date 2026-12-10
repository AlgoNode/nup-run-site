// The gate as the signed NodeUp release describes it: its ARC-56 interface and the program pins.
// build.sh copies both from the verified release archive into src/generated/ before the build.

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

const namedKeys: Record<string, { key: string }> = (
  arc56 as unknown as { state: { keys: { global: Record<string, { key: string }> } } }
).state.keys.global

/** Decodes the gate's global state: named keys from the ARC-56, then the per-seat and per-key families. */
export function decodeGlobal(params: AppParams): GateState {
  const raw = new Map<string, Uint8Array | bigint>()
  for (const { key, value } of params['global-state'] ?? []) {
    raw.set(key, value.type === 2 ? BigInt(value.uint) : b64(value.bytes))
  }
  const named: GateState['named'] = {}
  for (const [name, { key }] of Object.entries(namedKeys)) {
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
