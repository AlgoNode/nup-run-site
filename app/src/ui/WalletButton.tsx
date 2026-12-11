// A plain button until the user asks to connect (or a previous session exists): only then does the wallet chunk
// (use-wallet and the wallet SDKs) load.
import { type ComponentType, useEffect, useState } from 'react'

const STORAGE_KEY = '@txnlab/use-wallet:v5'

export function WalletButton() {
  const [Wallet, setWallet] = useState<ComponentType<{ open: boolean }> | null>(null)
  const [open, setOpen] = useState(false)
  const load = (andOpen: boolean) => {
    if (andOpen) setOpen(true)
    if (!Wallet) void import('../wallet').then((m) => setWallet(() => m.WalletArea))
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: resume a stored session once, on mount
  useEffect(() => {
    if (localStorage.getItem(STORAGE_KEY)?.includes('"activeWallet":"')) load(false)
  }, [])
  if (Wallet) return <Wallet open={open} />
  return (
    <button type="button" className="btn" onClick={() => load(true)}>
      Connect wallet
    </button>
  )
}
