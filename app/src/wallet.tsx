// The wallet chunk: use-wallet v5 with the Pera, Defly and Lute adapters on the configured network.
import { Dialog } from '@base-ui/react/dialog'
import { lute } from '@galaxypay/use-wallet-lute'
import { pera } from '@perawallet/use-wallet-pera'
import { defly } from '@txnlab/use-wallet-defly'
import { NetworkConfigBuilder, useWallet, WalletManager, WalletProvider } from '@txnlab/use-wallet-react'
import { useEffect, useState } from 'react'
import { short } from './chain'
import { cfg } from './config'
import { setSession } from './session'

const algod = { token: '', baseServer: cfg.algod }
const networks =
  cfg.network === 'mainnet'
    ? new NetworkConfigBuilder().mainnet({ algod }).build()
    : new NetworkConfigBuilder().testnet({ algod }).build()

const manager = new WalletManager({
  wallets: [pera(), defly(), lute({ siteName: 'nup.run' })],
  networks,
  defaultNetwork: cfg.network === 'mainnet' ? 'mainnet' : 'testnet',
})

function Area({ initialOpen }: { initialOpen: boolean }) {
  const { wallets, activeAddress, activeWallet, signTransactions } = useWallet()
  const [open, setOpen] = useState(initialOpen)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setSession({
      address: activeAddress,
      wallet: activeWallet?.metadata.name ?? null,
      signer: activeAddress ? (txns, indexes) => signTransactions(txns, indexes) : undefined,
    })
  }, [activeAddress, activeWallet, signTransactions])
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="btn">
        {activeAddress ? (
          <>
            <code>{short(activeAddress, 4)}</code> · {activeWallet?.metadata.name}
          </>
        ) : (
          'Connect wallet'
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="dialog-backdrop" />
        <Dialog.Popup className="dialog">
          <Dialog.Title>{activeAddress ? 'Wallet' : 'Connect a wallet'}</Dialog.Title>
          <Dialog.Description className="hint">
            {cfg.label}. The page never sees your keys: each transaction is shown and signed in the wallet.
          </Dialog.Description>
          {activeAddress && activeWallet ? (
            <>
              <p>
                <code>{activeAddress}</code>
              </p>
              {activeWallet.accounts.length > 1 && (
                <div className="wallet-list">
                  {activeWallet.accounts.map((a) => (
                    <button
                      key={a.address}
                      type="button"
                      className="btn"
                      aria-pressed={a.address === activeAddress}
                      onClick={() => activeWallet.setActiveAccount(a.address)}
                    >
                      <code>{short(a.address, 6)}</code>
                      {a.name && a.name !== a.address ? ` · ${a.name}` : ''}
                    </button>
                  ))}
                </div>
              )}
              <button type="button" className="btn" onClick={() => void activeWallet.disconnect()}>
                Disconnect {activeWallet.metadata.name}
              </button>
            </>
          ) : (
            <div className="wallet-list">
              {wallets.map((w) => (
                <button
                  key={w.walletKey}
                  type="button"
                  className="btn"
                  onClick={() => {
                    setError(null)
                    w.connect()
                      .then(() => setOpen(false))
                      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
                  }}
                >
                  <img src={w.metadata.icon} alt="" />
                  {w.metadata.name}
                </button>
              ))}
            </div>
          )}
          {error && <p className="bad">{error}</p>}
          <Dialog.Close className="btn">Close</Dialog.Close>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function WalletArea({ open }: { open: boolean }) {
  return (
    <WalletProvider manager={manager}>
      <Area initialOpen={open} />
    </WalletProvider>
  )
}
