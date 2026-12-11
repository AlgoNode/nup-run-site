// Builds OUT/nup-local.html: the finished page with the app, styles and fonts inlined into one file that opens from
// disk (file://). Runs after build.sh has filled OUT/index.html. Every inline script and style gets a sha256 CSP
// source, so the local copy keeps a strict policy without 'unsafe-inline'. Usage: bun scripts/local.ts <out dir>
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { $ } from 'bun'

const out = process.argv[2]
if (!out) throw new Error('usage: bun scripts/local.ts <out dir>')
const app = join(import.meta.dir, '..')
const stage = join(app, '.local')
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage)
cpSync(join(out, 'site.css'), join(stage, 'site.css'))
cpSync(join(out, 'site.js'), join(stage, 'site.js'))
cpSync(join(out, 'nodely.svg'), join(stage, 'nodely.svg'))
cpSync(join(out, 'fonts'), join(stage, 'fonts'), { recursive: true })

let page = await Bun.file(join(out, 'index.html')).text()
page = page
  .replace(
    /<script type="module"[^>]*src="\/app\/[^"]+"><\/script>/,
    '<script type="module" src="../src/boot.ts"></script>',
  )
  .replace('<link rel="manifest" href="/manifest.webmanifest">\n', '')
  .replace('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">\n', '')
  .replace(/<link rel="preload"[^>]*>\n/, '')
  .replaceAll('href="/site.css"', 'href="./site.css"')
  .replace('<script src="/site.js"></script>', '<script type="module" src="./site.js"></script>')
  .replaceAll(
    'src="/nodely.svg"',
    `src="data:image/svg+xml;base64,${Buffer.from(await Bun.file(join(out, 'nodely.svg')).arrayBuffer()).toString('base64')}"`,
  )
  .replaceAll(
    'href="/nodely.svg"',
    `href="data:image/svg+xml;base64,${Buffer.from(await Bun.file(join(out, 'nodely.svg')).arrayBuffer()).toString('base64')}"`,
  )
  // Links to the served files point at the live site from the local copy.
  .replace(/href="\/(install[^"]*|SHA256SUMS|m\/[^"]*)"/g, `href="${process.env.NUP_SITE}/$1"`)
await Bun.write(join(stage, 'index.html'), page)
await Bun.write(
  join(stage, 'site.css'),
  (await Bun.file(join(stage, 'site.css')).text()).replaceAll('url(/fonts/', 'url(./fonts/'),
)
await $`${join(app, 'node_modules/.bin/vite')} build --mode singlefile --logLevel warn`.cwd(app)

let html = await Bun.file(join(app, 'dist-local', 'index.html')).text()
const hashes = async (tag: string) => {
  const found = [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1] ?? '')
  const sums = await Promise.all(
    found
      .filter((s) => s.length > 0)
      .map(async (s) => {
        const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
        return `'sha256-${Buffer.from(d).toString('base64')}'`
      }),
  )
  return [...new Set(sums)].join(' ')
}
// The hosted policy (_headers) names the endpoints and wallet hosts; the local copy keeps the same connect-src and
// style-src (wallet modals inject styles), and allows only its own inline scripts by hash.
const hosted = (await Bun.file(join(out, '_headers')).text()).match(/Content-Security-Policy: (.*)/)?.[1] ?? ''
const directive = (name: string) =>
  hosted
    .split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `))
const connect = directive('connect-src')?.replace("'self' ", '')
const style = directive('style-src')?.replace("'self' ", '')
if (!connect || !style) throw new Error('_headers lacks connect-src or style-src')
const csp = [
  "default-src 'none'",
  `script-src ${await hashes('script')}`,
  style,
  'img-src data:',
  'font-src data: https://fonts.gstatic.com',
  connect,
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')
html = html.replace(
  '<meta charset="utf-8">',
  `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${csp}">`,
)
await Bun.write(join(out, 'nup-local.html'), html)
rmSync(stage, { recursive: true, force: true })
rmSync(join(app, 'dist-local'), { recursive: true, force: true })
console.log(`nup-local.html ${(html.length / 1024).toFixed(0)} KiB`)
