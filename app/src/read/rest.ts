// Plain REST reads for the governance view (no algosdk): JSON from algod and the indexer, the gate's boxes.
import { b64 } from '../chain'
import { cfg } from '../config'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    path: string,
  ) {
    super(`${path}: HTTP ${status}`)
  }
}

export async function getJson<T>(base: string, path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(base + path, { headers: { accept: 'application/json' }, signal })
  if (!res.ok) throw new HttpError(res.status, path)
  return (await res.json()) as T
}

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))

/** Names of the gate's boxes whose first byte is one of `prefixes` (permits and receipts are skipped). */
export async function boxNames(appId: number, prefixes: string): Promise<Uint8Array[]> {
  const r = await getJson<{ boxes: { name: string }[] }>(cfg.algod, `/v2/applications/${appId}/boxes`)
  return r.boxes
    .map((b) => b64(b.name))
    .filter((n) => n.length > 0 && prefixes.includes(String.fromCharCode(n[0] ?? 0)))
}

export async function boxValue(appId: number, name: Uint8Array): Promise<Uint8Array | null> {
  try {
    const r = await getJson<{ value: string }>(
      cfg.algod,
      `/v2/applications/${appId}/box?name=${encodeURIComponent(`b64:${toB64(name)}`)}`,
    )
    return b64(r.value)
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null
    throw e
  }
}
