// What the Validator view reads from algod, behind one small interface so tests can replay a captured private
// ledger. The live source uses the configured algod's REST API (no algosdk on the find path).
import type { AppParams } from '../chain'
import { b64 } from '../chain'
import { cfg } from '../config'

export interface Source {
  round(): Promise<number>
  /** Latest block timestamp (seconds), the clock the calendar uses. */
  time(round: number): Promise<number>
  app(id: number): Promise<AppParams>
  /** Box value, or null when the box does not exist. */
  box(app: number, name: Uint8Array): Promise<Uint8Array | null>
  boxNames(app: number): Promise<Uint8Array[]>
  /** Online stake of an account at the current round (0 when offline). */
  stake(addr: string): Promise<bigint>
  onlineStake(): Promise<bigint>
}

const toB64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b))

export function liveSource(base = cfg.algod): Source {
  const get = async <T>(path: string, missing?: number): Promise<T | null> => {
    const res = await fetch(base + path, { headers: { accept: 'application/json' } })
    if (missing && res.status === missing) return null
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
    return (await res.json()) as T
  }
  const must = async <T>(path: string): Promise<T> => (await get<T>(path)) as T
  return {
    round: async () => (await must<{ 'last-round': number }>('/v2/status'))['last-round'],
    time: async (round) =>
      (await must<{ block: { ts: number } }>(`/v2/blocks/${round}?format=json&header-only=true`)).block.ts,
    app: async (id) => (await must<{ params: AppParams }>(`/v2/applications/${id}`)).params,
    box: async (app, name) => {
      const r = await get<{ value: string }>(
        `/v2/applications/${app}/box?name=${encodeURIComponent(`b64:${toB64(name)}`)}`,
        404,
      )
      return r ? b64(r.value) : null
    },
    boxNames: async (app) => {
      // Newer algod pages with max/next; older ones ignore both and return every name.
      const out: Uint8Array[] = []
      let next = ''
      for (let i = 0; i < 1000; i++) {
        const r = await must<{ boxes: { name: string }[]; 'next-token'?: string }>(
          `/v2/applications/${app}/boxes?max=1000${next ? `&next=${encodeURIComponent(next)}` : ''}`,
        )
        for (const b of r.boxes) out.push(b64(b.name))
        if (!r['next-token'] || r['next-token'] === next) break
        next = r['next-token']
      }
      return out
    },
    stake: async (addr) => {
      const a = await must<{ status: string; amount: number }>(`/v2/accounts/${addr}?exclude=all`)
      return a.status === 'Online' ? BigInt(a.amount) : 0n
    },
    onlineStake: async () => BigInt((await must<{ 'online-money': number }>('/v2/ledger/supply'))['online-money']),
  }
}

/** Runs `f` over `items` with at most `n` in flight (box reads on a public algod). */
export async function pool<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await f(items[i] as T)
      }
    }),
  )
  return out
}
