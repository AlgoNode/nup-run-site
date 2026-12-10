// Reverse NFD names for the governors panel, read on-chain from the NFD registry's reverse index through the
// configured algod (NFD's own SDK, @txnlab/nfd-sdk/lookup): no extra host in the CSP, works from the local file.
// Loaded as its own chunk after the panel renders; any failure leaves the addresses without names.
import { AlgorandClient } from '@algorandfoundation/algokit-utils'
import { NfdRegistryId, NfdResolver } from '@txnlab/nfd-sdk/lookup'
import { cfg } from '../config'

/** The registry for this network, or null where NFD has none (private ledgers, betanet). */
function registry(): bigint | null {
  if (cfg.network === 'mainnet') return BigInt(NfdRegistryId.MAINNET)
  if (cfg.network === 'testnet') return BigInt(NfdRegistryId.TESTNET)
  return null
}

/** Primary verified NFD name per address; addresses without one are left out. */
export async function reverseNames(addresses: string[]): Promise<Map<string, string>> {
  const registryId = registry()
  if (registryId === null || !addresses.length) return new Map()
  const algorand = AlgorandClient.fromConfig({ algodConfig: { server: cfg.algod } })
  const found = await new NfdResolver({ algorand, registryId }).resolveAddresses(addresses, { view: 'tiny' })
  return new Map(Object.entries(found).flatMap(([a, n]) => (n?.name ? [[a, n.name] as [string, string]] : [])))
}
