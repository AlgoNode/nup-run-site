// The connected wallet account, shared between the lazily loaded wallet chunk and the views.
import { useSyncExternalStore } from 'react'

/** Signs the given indexes of a group; set by the wallet chunk while a wallet is connected. */
export type Signer = (txns: import('algosdk').Transaction[], indexes: number[]) => Promise<(Uint8Array | null)[]>

export interface Session {
  address: string | null
  wallet: string | null
  signer?: Signer
}

let state: Session = { address: null, wallet: null }

export function getSession(): Session {
  return state
}
const listeners = new Set<() => void>()

export function setSession(next: Session): void {
  if (next.address === state.address && next.wallet === state.wallet && next.signer === state.signer) return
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
    () => state,
  )
}
