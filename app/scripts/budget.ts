// Bundle budget for the hosted build, from the Vite chunk manifest. Gzipped sizes:
//   first paint (page, styles, site.js, boot chunk) <= 120 KB
//   governance read path (boot, app shell, Governance and their static imports) <= 250 KB
//   the wallet chunk and its imports load only after "Connect wallet" (never a static import of the read path).
// Usage: bun scripts/budget.ts <manifest.json> <site dir>
import { gzipSync } from 'bun'

const [manifestPath, site] = process.argv.slice(2)
if (!manifestPath || !site) throw new Error('usage: bun scripts/budget.ts <manifest.json> <site dir>')
type Chunk = { file: string; imports?: string[]; dynamicImports?: string[]; src?: string }
const manifest: Record<string, Chunk> = await Bun.file(manifestPath).json()
const gz = async (path: string) => gzipSync(new Uint8Array(await Bun.file(`${site}/${path}`).arrayBuffer())).length
const closure = (keys: string[]) => {
  const seen = new Set<string>()
  const walk = (k: string) => {
    if (seen.has(k)) return
    seen.add(k)
    for (const i of manifest[k]?.imports ?? []) walk(i)
  }
  for (const k of keys) walk(k)
  return seen
}
const key = (src: string) => {
  const k = Object.keys(manifest).find((x) => x === src || manifest[x]?.src === src)
  if (!k) throw new Error(`no chunk for ${src}`)
  return k
}
const sum = async (keys: Set<string>) => {
  let n = 0
  for (const k of keys) n += await gz(`app/${manifest[k]?.file}`)
  return n
}
const boot = closure([key('src/boot.ts')])
const firstPaint = (await gz('index.html')) + (await gz('site.css')) + (await gz('site.js')) + (await sum(boot))
const read = closure([key('src/boot.ts'), key('src/app.tsx'), key('src/views/Governance.tsx')])
const readPath = (await sum(read)) - (await sum(boot)) + firstPaint
const wallet = key('src/wallet.tsx')
const fail = (m: string) => {
  console.error(`FAIL budget: ${m}`)
  process.exit(1)
}
if (read.has(wallet)) fail('the governance read path imports the wallet chunk statically')
if (firstPaint > 120_000) fail(`first paint ${firstPaint} B gzipped > 120 KB`)
if (readPath > 250_000) fail(`governance read path ${readPath} B gzipped > 250 KB`)
console.log(
  `PASS budget: first paint ${(firstPaint / 1000).toFixed(1)} KB, governance read ${(readPath / 1000).toFixed(1)} KB gzipped`,
)
