// The build defines __NUP__ (vite.config.ts); tests get the testnet values.
;(globalThis as Record<string, unknown>).__NUP__ = {
  network: 'testnet',
  label: 'Algorand testnet',
  appId: '781362887',
  creator: 'COOP4HTKFJZCEZBDXCTCQBVIGOQXLBPNMBASVT3MYUCSDRZVYRVHFR6P2E',
  algod: 'https://testnet-api.4160.nodely.dev',
  indexer: 'https://testnet-idx.4160.nodely.dev',
  registry: '781362885',
  reti: '781261062',
  mirror: 'https://nup.run/m',
  updater: '0.5.11',
  local: false,
}
