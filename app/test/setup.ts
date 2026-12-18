// The build defines __NUP__ (vite.config.ts); tests get the mainnet values (networks/mainnet.env).
;(globalThis as Record<string, unknown>).__NUP__ = {
  network: 'mainnet',
  label: 'Algorand mainnet',
  appId: '3814814814',
  creator: 'BYWHDDCKY5QTP3ZAKF4LIHICZXOP5LR6FBLDUJ4NQG6BQZZYITWVGSEKVA',
  algod: 'https://mainnet-api.4160.nodely.dev',
  indexer: 'https://mainnet-idx.4160.nodely.dev',
  registry: '3817328145',
  reti: '2714516089',
  mirror: 'https://nup.run/m',
  updater: '0.5.14',
  local: false,
}
