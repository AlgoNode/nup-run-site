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

export class HttpError extends Error {
  constructor(
    readonly status: number,
    path: string,
  ) {
    super(`${path}: HTTP ${status}`)
  }
}

/** JSON from an algod or indexer REST path; HttpError on a non-2xx answer. */
export async function getJson<T>(base: string, path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(base + path, { headers: { accept: 'application/json' }, signal })
  if (!res.ok) throw new HttpError(res.status, path)
  return (await res.json()) as T
}

export const status = () => getJson<{ 'last-round': number }>(cfg.algod, '/v2/status')
export const application = (id: number) =>
  getJson<{ id: number; params: AppParams }>(cfg.algod, `/v2/applications/${id}`)

/** A box value from algod's REST API, or null when the box does not exist (404). */
export async function boxValue(appId: number, name: Uint8Array, base = cfg.algod): Promise<Uint8Array | null> {
  try {
    const r = await getJson<{ value: string }>(
      base,
      `/v2/applications/${appId}/box?name=${encodeURIComponent(`b64:${toB64(name)}`)}`,
    )
    return b64(r.value)
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null
    throw e
  }
}

// ---- byte helpers: the one copy every module uses (no algosdk) ----

/** Decodes base64. */
export function b64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
}
/** Encodes base64. */
export const toB64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b))
export function hex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}
export const fromHex = (s: string): Uint8Array => Uint8Array.from(s.match(/../g) ?? [], (h) => Number.parseInt(h, 16))
export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s)
export const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i])
export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
/** Big-endian uint64, as the AVM's itob writes it. */
export function itob(n: number | bigint): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(n))
  return b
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
