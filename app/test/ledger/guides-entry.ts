// The hosted app plus a wallet that signs with a private-ledger key. Built only by guides-e2e.ts, never shipped.
import algosdk from 'algosdk'
import '../../src/boot'
import { setSession } from '../../src/session'

Object.assign(globalThis, {
  /** `as`: the rekeyed account these words sign for. */
  nupTestWallet(words: string, as?: string) {
    const { addr, sk } = algosdk.mnemonicToSecretKey(words)
    setSession({
      address: as ?? addr.toString(),
      wallet: 'test wallet',
      signer: async (txns, indexes) => txns.map((t, i) => (indexes.includes(i) ? t.signTxn(sk) : null)),
    })
    return addr.toString()
  },
})
