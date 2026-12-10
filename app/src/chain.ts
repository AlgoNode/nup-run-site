// Reads from the configured algod over its REST API (free Nodely endpoints answer CORS for any origin).
// P2 adds history (time-travel /versions + msgpack blocks) and the indexer fallback behind this module.
// Addresses are encoded with @noble/hashes + @scure/base rather than algosdk: algosdk adds about 107 KB gzipped,
// which would push the read-only governance view past its bundle budget. algosdk loads with the signing paths.
import { sha512_256 } from '@noble/hashes/sha2.js'
import { base32nopad } from '@scure/base'
import { cfg } from './config'

export interface TealValue {
  type: number
  bytes: string
  uint: number | bigint
}
export interface AppParams {
  'approval-program': string
  'clear-state-program': string
  creator: string
  'global-state'?: { key: string; value: TealValue }[]
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(cfg.algod + path, { headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
  return (await res.json()) as T
}

export const status = () => get<{ 'last-round': number }>('/v2/status')
export const application = (id: number) => get<{ id: number; params: AppParams }>(`/v2/applications/${id}`)

export function b64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
}
export function hex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}
export async function sha256(b: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource))
}
/** Algorand address: base32 of the 32-byte key followed by the last 4 bytes of its SHA-512/256. */
export function address(b: Uint8Array): string {
  const check = sha512_256(b).slice(-4)
  const out = new Uint8Array(36)
  out.set(b)
  out.set(check, 32)
  return base32nopad.encode(out)
}
export function u64(b: Uint8Array, at = 0): bigint {
  return new DataView(b.buffer, b.byteOffset + at, 8).getBigUint64(0)
}
export function short(a: string, n = 6): string {
  return a.length > 2 * n + 1 ? `${a.slice(0, n)}…${a.slice(-n)}` : a
}
