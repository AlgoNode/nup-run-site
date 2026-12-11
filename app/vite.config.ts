// Two builds of one app.
// - default: the hosted build. Entry src/boot.ts only (no HTML); build.sh injects the tags from the manifest into the
//   page it fills, so the static Install page keeps working without JavaScript.
// - singlefile: nup-local.html, one self-contained file that opens from disk (file://). build.sh writes the filled page
//   to .local/index.html with a script tag for ../src/boot.ts; vite-plugin-singlefile inlines every chunk and asset.
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

const required = ['NUP_NETWORK', 'NUP_NETWORK_LABEL', 'NUP_APP_ID', 'NUP_CREATOR', 'NUP_ALGOD', 'NUP_UPDATER_VERSION']

export default defineConfig(({ mode }) => {
  const missing = required.filter((k) => !process.env[k])
  if (missing.length) throw new Error(`build.sh sets ${missing.join(', ')}`)
  const env = (k: string) => JSON.stringify(process.env[k] ?? '')
  const define = {
    // Defly Connect (WalletConnect v1) reads Node's global.
    global: 'globalThis',
    __NUP__: `{network:${env('NUP_NETWORK')},label:${env('NUP_NETWORK_LABEL')},appId:${env('NUP_APP_ID')},creator:${env('NUP_CREATOR')},algod:${env('NUP_ALGOD')},indexer:${env('NUP_INDEXER')},registry:${env('NUP_REGISTRY')},reti:${env('NUP_RETI')},mirror:${env('NUP_MIRROR')},updater:${env('NUP_UPDATER_VERSION')},local:${mode === 'singlefile'}}`,
  }
  if (mode === 'singlefile') {
    return {
      root: '.local',
      define,
      plugins: [react(), viteSingleFile({ removeViteModuleLoader: true })],
      build: { outDir: '../dist-local', emptyOutDir: true, assetsInlineLimit: 100_000_000 },
    }
  }
  return {
    define,
    base: '/app/',
    plugins: [react()],
    build: {
      outDir: process.env.NUP_APP_OUT ?? 'dist',
      emptyOutDir: true,
      manifest: true,
      assetsDir: '',
      rollupOptions: { input: 'src/boot.ts' },
    },
  }
})
