// The app in a real browser on a private ledger, and the helpers the guide tests drive it with. Used by guides-e2e.ts
// and guides-cases-e2e.ts. NUP_SITE is a build.sh output: its page and styles are used with an app built for the ledger.
import { mkdirSync, mkdtempSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { build } from 'vite'

const app = new URL('../..', import.meta.url).pathname
const {
  NUP_ALGOD: algod = '',
  NUP_SITE: site = '',
  NUP_SHOTS: shots,
  TMPDIR: tmp,
  NUP_GOAL_BIN: goal = 'goal',
} = process.env
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(algod) || !site || !tmp)
  throw new Error('private ledger, NUP_SITE and TMPDIR required')
export const env = Object.fromEntries(
  (await Bun.file(process.argv[2] as string).text())
    .trim()
    .split('\n')
    .map((l) => l.split('=') as [string, string]),
)
export const work = mkdtempSync(`${tmp}/guides-`)
if (shots) mkdirSync(shots, { recursive: true })
/** The 25 words of a throwaway account in the private ledger's own wallet. */
export const wordsOf = (address: string) =>
  Bun.spawnSync([goal, 'account', 'export', '-a', address])
    .stdout.toString()
    .match(/"([a-z ]+)"/)?.[1] ?? ''

const cfg = {
  network: 'private',
  label: 'Private test network',
  appId: env.gate,
  creator: env.owner,
  algod,
  indexer: algod,
  registry: env.registry,
  reti: env.reti,
  mirror: 'https://nup.run/m',
  updater: '0.5.14',
  local: false,
}
await build({
  root: app,
  configFile: false,
  logLevel: 'error',
  base: '/app/',
  define: { global: 'globalThis', __NUP__: JSON.stringify(cfg) },
  plugins: [react()],
  build: {
    outDir: work,
    emptyOutDir: true,
    manifest: true,
    assetsDir: '',
    rollupOptions: { input: `${app}test/ledger/guides-entry.ts` },
  },
})
const manifest = await Bun.file(`${work}/.vite/manifest.json`).json()
const entry = manifest['test/ledger/guides-entry.ts'].file
const page = (await Bun.file(`${site}/index.html`).text()).replace(/\/app\/boot-[^"]+\.js/, `/app/${entry}`)
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } })
    const f = Bun.file(path.startsWith('/app/') ? `${work}/${path.slice(5)}` : `${site}${path}`)
    return (await f.exists()) ? new Response(f) : new Response('', { status: 404 })
  },
})

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium') ?? 'chromium'
// Chrome's own socket path must stay under 108 characters: a short temp directory, not the ledger's.
const browser = Bun.spawn(
  [
    chrome,
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--remote-debugging-port=0',
    `--user-data-dir=${work}/chrome`,
    'about:blank',
  ],
  {
    env: { ...process.env, TMPDIR: process.env.XDG_RUNTIME_DIR ?? '/tmp' },
    stderr: Bun.file(`${work}/chrome.log`),
    stdout: 'ignore',
  },
)
let port = ''
for (let i = 0; i < 60 && !port; i++) {
  await Bun.sleep(250)
  const f = Bun.file(`${work}/chrome/DevToolsActivePort`)
  if (await f.exists()) port = (await f.text()).split('\n')[0] ?? ''
}
if (!port) throw new Error(`Chrome did not start: ${await Bun.file(`${work}/chrome.log`).text()}`)
const tab = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()) as {
  webSocketDebuggerUrl: string
}
const ws = new WebSocket(tab.webSocketDebuggerUrl)
await new Promise((r) => {
  ws.onopen = r
})
let id = 0
const waiting = new Map<number, (v: Record<string, never>) => void>()
export const errors: string[] = []
ws.onmessage = (m) => {
  const d = JSON.parse(String(m.data))
  if (d.id) waiting.get(d.id)?.(d.result)
  else if (d.method === 'Runtime.exceptionThrown')
    errors.push(d.params.exceptionDetails.exception?.description ?? 'exception')
}
export const cmd = (method: string, params = {}) =>
  // biome-ignore lint/suspicious/noExplicitAny: raw DevTools answers
  new Promise<any>((r) => {
    waiting.set(++id, r)
    ws.send(JSON.stringify({ id, method, params }))
  })
export const js = async (expression: string) => {
  const r = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
  if (r.exceptionDetails) throw new Error(`${expression.slice(0, 80)}: ${r.exceptionDetails.exception?.description}`)
  return r.result?.value
}
export const size = (width: number, height = 900) =>
  cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
export const text = () => js('document.querySelector("#app")?.innerText ?? ""') as Promise<string>
export async function until(what: string, f: () => Promise<unknown>) {
  for (let i = 0; i < 60; i++) {
    if (await f()) return
    await Bun.sleep(250)
  }
  throw new Error(`timed out: ${what}\n${(await text()).slice(0, 3000)}`)
}
export const see = (t: string) => until(`text "${t}"`, async () => (await text()).includes(t))
export const find = (label: string) =>
  `[...document.querySelectorAll('#app button, #app summary, #app .choice label')].find((b) => b.innerText.trim().startsWith(${JSON.stringify(label)}))`
export async function press(label: string) {
  await until(`button "${label}"`, () => js(`!!${find(label)} && !${find(label)}.disabled`))
  await js(`${find(label)}.click()`)
}
/** Sets a field by the start of its label, the way React sees typing. */
export const type = (label: string, value: string) =>
  js(`(() => { const l = [...document.querySelectorAll('#app label')].find((x) => x.innerText.trim().startsWith(${JSON.stringify(label)}))
    const i = l.querySelector('input, textarea, select')
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value').set.call(i, ${JSON.stringify(value)})
    i.dispatchEvent(new Event(i.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })()`)
export const wallet = (words: string) => js(`nupTestWallet(${JSON.stringify(words)})`)
let n = 0
/** Both widths: the page never runs wider than the screen; with NUP_SHOTS, a picture of each. */
export async function look(name: string) {
  n++
  for (const [kind, width] of [
    ['desktop', 1180],
    ['phone', 390],
  ] as const) {
    await size(width)
    await Bun.sleep(200)
    const over = await js('document.documentElement.scrollWidth - innerWidth')
    if (over > 0) throw new Error(`${name}: ${over}px wider than a ${kind} screen`)
    if (!shots) continue
    await size(width, await js('document.documentElement.scrollHeight'))
    await Bun.sleep(150)
    const { data } = await cmd('Page.captureScreenshot', { format: 'png' })
    await Bun.write(`${shots}/${String(n).padStart(2, '0')}-${name}-${kind}.png`, Buffer.from(data, 'base64'))
  }
  await size(1180)
}
export const ok = (cond: unknown, what: string) => {
  if (!cond) throw new Error(`FAIL ${what}`)
  console.log('PASS', what)
}

/** Opens the Validator page. */
export async function open() {
  for (const d of ['Runtime', 'Page']) await cmd(`${d}.enable`)
  await cmd('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: work, eventsEnabled: false })
  const origin = `http://127.0.0.1:${server.port}`
  await cmd('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] })
  await size(1180)
  await cmd('Page.navigate', { url: `${origin}/#/validator` })
  await cmd('Page.bringToFront')
  await see('Set up upgrades')
}
/** The newest saved request file with this prefix. */
function saved(prefix: string): string {
  const [file] = [...new Bun.Glob(`${prefix}-*.json`).scanSync(work)]
    .map((f) => `${work}/${f}`)
    .sort((a, b) => Bun.file(b).lastModified - Bun.file(a).lastModified)
  if (!file) throw new Error(`no ${prefix} request file was saved`)
  return file
}
export const savedRequest = (prefix: string): Promise<{ amount: number; escrow: string }> =>
  Bun.file(saved(prefix)).json()
/** Gives that file to the open file field. */
export async function openSaved(prefix: string) {
  await see('Open request file')
  const { root } = await cmd('DOM.getDocument')
  const { nodeId } = await cmd('DOM.querySelector', { nodeId: root.nodeId, selector: '#app input[type=file]' })
  await cmd('DOM.setFileInputFiles', { nodeId, files: [saved(prefix)] })
}
export function close() {
  browser.kill()
  server.stop(true)
}
