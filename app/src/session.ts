// The connected wallet account, shared between the lazily loaded wallet chunk and the views.
import { useSyncExternalStore } from 'react'

export interface Session {
  address: string | null
  wallet: string | null
}

let state: Session = { address: null, wallet: null }
const listeners = new Set<() => void>()

export function setSession(next: Session): void {
  if (next.address === state.address && next.wallet === state.wallet) return
  state = next
  for (const l of listeners) l()
}

export function useSession(): Session {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
}
