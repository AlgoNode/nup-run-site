// Writes OUT/sw.js over the finished site: precache the app shell (page, styles, fonts, app chunks) and nothing
// else. The installers, their dispatchers, manifests in /m and SHA256SUMS are never cached or served by the worker,
// and chain requests go straight to the network. Usage: bun scripts/sw.ts <out dir>
import { generateSW } from 'workbox-build'

const out = process.argv[2]
if (!out) throw new Error('usage: bun scripts/sw.ts <out dir>')
const { count, size, warnings } = await generateSW({
  globDirectory: out,
  globPatterns: [
    'index.html',
    'site.css',
    'site.js',
    'nodely.svg',
    'manifest.webmanifest',
    'fonts/*.woff2',
    'icons/*.png',
    'app/*.js',
  ],
  globIgnores: ['install*', 'm/**', 'SHA256SUMS', 'nup-local.html', 'sw.js', 'workbox-*.js', '404.html'],
  swDest: `${out}/sw.js`,
  inlineWorkboxRuntime: true,
  skipWaiting: false,
  clientsClaim: false,
  cleanupOutdatedCaches: true,
  // Only "/" (hash routes) is a navigation; anything else falls through to the network.
  navigateFallback: '/index.html',
  navigateFallbackAllowlist: [/^\/$/, /^\/index\.html$/],
  sourcemap: false,
  mode: 'production',
  // The read path (shell, Governance) is precached. Larger chunks (wallet SDKs) are cached when first used; their
  // names carry a content hash, so a cached copy is never stale.
  maximumFileSizeToCacheInBytes: 256 * 1024,
  runtimeCaching: [
    {
      urlPattern: ({ url }) => url.origin === self.location.origin && url.pathname.startsWith('/app/'),
      handler: 'CacheFirst',
      options: { cacheName: 'app-chunks', expiration: { maxEntries: 80 } },
    },
  ],
})
for (const w of warnings) if (!w.includes('will not be precached')) console.warn(w)
console.log(`sw.js precaches ${count} files, ${(size / 1024).toFixed(0)} KiB`)
