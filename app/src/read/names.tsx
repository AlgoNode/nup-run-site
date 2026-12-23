// NFD names beside addresses. An address asks for its name when it renders; asks are collected and sent as one lookup
// (read/nfd.ts, on-chain through the configured algod). The address always stays visible: a name can change hands.
import { useEffect, useSyncExternalStore } from 'react'
import { short } from '../chain'

type Lookup = (addresses: string[]) => Promise<Map<string, string>>

/** Read addresses: a name, or null for an address without one. */
const names = new Map<string, string | null>()
const asked = new Set<string>()
const listeners = new Set<() => void>()
let queue: string[] = []

const lookup: Lookup = async (a) => (await import('./nfd')).reverseNames(a)

/** Looks up the addresses not read yet. A failed lookup leaves them without a name; a later render may ask again. */
export async function loadNames(addresses: string[], by: Lookup = lookup): Promise<void> {
  const fresh = [...new Set(addresses)].filter((a) => !names.has(a))
  if (!fresh.length) return
  try {
    const found = await by(fresh)
    for (const a of fresh) names.set(a, found.get(a) ?? null)
  } catch {
    for (const a of fresh) asked.delete(a)
  }
  for (const l of listeners) l()
}

function ask(address: string) {
  if (asked.has(address)) return
  asked.add(address)
  if (!queue.length)
    setTimeout(() => {
      const batch = queue
      queue = []
      void loadNames(batch)
    }, 50)
  queue.push(address)
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** The address's NFD name, or null while unread and when it has none. */
export function useName(address: string): string | null {
  useEffect(() => ask(address), [address])
  const read = () => names.get(address) ?? null
  return useSyncExternalStore(subscribe, read, read)
}

/** An address with its NFD name in front: `n` characters from each end, or all of it with `full`. */
export function Addr({ a, n, full }: { a: string; n?: number; full?: boolean }) {
  const name = useName(a)
  return (
    <>
      {name && <strong className="nfd">{name} </strong>}
      <code title={a}>{full ? a : short(a, n)}</code>
    </>
  )
}
