// Every Validator guide in a real browser against the real contracts on a private ledger: set up, book, automatic,
// skip, cancel, end, continue. Run like booking-e2e.ts, through delegate.sh:
//   NUP_E2E=test/ledger/guides-e2e.ts NUP_SITE=<built site> [NUP_SHOTS=<dir>] bash test/ledger/delegate.sh <repo>
// NUP_SITE is a build.sh output: its page and styles are used with an app built for the private ledger.
import { mkdirSync, mkdtempSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import algosdk from 'algosdk'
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
const env = Object.fromEntries(
  (await Bun.file(process.argv[2] as string).text())
    .trim()
    .split('\n')
    .map((l) => l.split('=') as [string, string]),
)
const work = mkdtempSync(`${tmp}/guides-`)
if (shots) mkdirSync(shots, { recursive: true })
const exported = Bun.spawnSync([goal, 'account', 'export', '-a', env.owner as string]).stdout.toString()
const ownerWords = exported.match(/"([a-z ]+)"/)?.[1] ?? ''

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
const errors: string[] = []
ws.onmessage = (m) => {
  const d = JSON.parse(String(m.data))
  if (d.id) waiting.get(d.id)?.(d.result)
  else if (d.method === 'Runtime.exceptionThrown')
    errors.push(d.params.exceptionDetails.exception?.description ?? 'exception')
}
const cmd = (method: string, params = {}) =>
  // biome-ignore lint/suspicious/noExplicitAny: raw DevTools answers
  new Promise<any>((r) => {
    waiting.set(++id, r)
    ws.send(JSON.stringify({ id, method, params }))
  })
const js = async (expression: string) => {
  const r = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
  if (r.exceptionDetails) throw new Error(`${expression.slice(0, 80)}: ${r.exceptionDetails.exception?.description}`)
  return r.result?.value
}
const size = (width: number, height = 900) =>
  cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
const text = () => js('document.querySelector("#app").innerText') as Promise<string>
async function until(what: string, f: () => Promise<unknown>) {
  for (let i = 0; i < 60; i++) {
    if (await f()) return
    await Bun.sleep(250)
  }
  throw new Error(`timed out: ${what}\n${(await text()).slice(0, 3000)}`)
}
const see = (t: string) => until(`text "${t}"`, async () => (await text()).includes(t))
const find = (label: string) =>
  `[...document.querySelectorAll('#app button, #app summary, #app .choice label')].find((b) => b.innerText.trim().startsWith(${JSON.stringify(label)}))`
async function press(label: string) {
  await until(`button "${label}"`, () => js(`!!${find(label)} && !${find(label)}.disabled`))
  await js(`${find(label)}.click()`)
}
/** Sets a field by the start of its label, the way React sees typing. */
const type = (label: string, value: string) =>
  js(`(() => { const l = [...document.querySelectorAll('#app label')].find((x) => x.innerText.trim().startsWith(${JSON.stringify(label)}))
    const i = l.querySelector('input, textarea, select')
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value').set.call(i, ${JSON.stringify(value)})
    i.dispatchEvent(new Event(i.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })()`)
const wallet = (words: string) => js(`nupTestWallet(${JSON.stringify(words)})`)
let n = 0
/** Both widths: the page never runs wider than the screen; with NUP_SHOTS, a picture of each. */
async function look(name: string) {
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
const ok = (cond: unknown, what: string) => {
  if (!cond) throw new Error(`FAIL ${what}`)
  console.log('PASS', what)
}

try {
  for (const d of ['Runtime', 'Page']) await cmd(`${d}.enable`)
  await cmd('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: work, eventsEnabled: false })
  const origin = `http://127.0.0.1:${server.port}`
  await cmd('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] })
  await size(1180)
  await cmd('Page.navigate', { url: `${origin}/#/validator` })
  await cmd('Page.bringToFront')
  await see('Set up upgrades')
  await look('start')

  // Set up, with a new key.
  await press('Set up upgrades')
  await see('Risks to know first')
  await look('setup-how')
  await press('I understand, start')
  await see('Why you need a separate account')
  await look('setup-key')
  await press('Create the account')
  await see('Save the key, or you lose the account')
  await until('covered QR', () => js('!!document.querySelector(".key-qr .veiled img")'))
  const src = () => js('document.querySelector(".key-qr img")?.src')
  const covered = await src()
  ok(!(await js('!!document.querySelector(".words")')), 'the 25 words are not on the page by default')
  await look('setup-save')
  const [x, y] = JSON.parse(
    await js(`(() => { const e = document.querySelector('.key-qr button'); e.scrollIntoView({ block: 'center', behavior: 'instant' })
      const r = e.getBoundingClientRect(); return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]) })()`),
  )
  const veiled = () => js('!!document.querySelector(".key-qr .veiled")')
  for (let i = 0; i < 12; i++) {
    await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await until('QR shown on hover', async () => !(await veiled()) && (await src()) !== covered)
    await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 })
    await until('QR covered again', async () => (await veiled()) && (await src()) === covered)
  }
  ok(true, 'the QR shows the key only under the mouse; covered, it is a stand-in')
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true })
  const tap = async () => {
    await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await tap()
  await until('QR shown on tap', async () => !(await js('!!document.querySelector(".key-qr .veiled")')))
  await tap()
  await until('QR covered by a second tap', () => js('!!document.querySelector(".key-qr .veiled")'))
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: false })
  ok(true, 'a tap shows it and a second tap hides it')
  await press('Show 25 words')
  const words = (await js(
    '[...document.querySelectorAll(".words li")].map((l) => l.innerText.trim()).join(" ")',
  )) as string
  const b = algosdk.mnemonicToSecretKey(words).addr.toString()
  await press('Hide 25 words')
  ok(!(await js('!!document.querySelector(".words")')), 'the words hide again')
  await press('Copy 25 words')
  await see('Copied')
  ok(
    (await js('navigator.clipboard.readText()')) === words,
    'Copy puts the words on the clipboard without showing them',
  )
  await press("I've saved it")
  await see('removed from the clipboard')
  ok((await js('navigator.clipboard.readText()')).trim() === '', 'going on clears the clipboard')
  await type('In your wallet', env.owner as string)
  await see('This is a different account')
  ok(await js(`${find('Continue')}.disabled`), 'another address does not pass the check')
  await type('In your wallet', b)
  await see('It matches')
  await look('setup-check')
  await press('Continue')
  await see('Which node is this permission for?')
  await type('Your validator account', env.owner as string)
  await look('setup-node')
  await press('Continue')
  await see('already has an active permission')
  ok(true, 'an account with an active permission is warned before it pays twice')
  await press('Continue')
  await see('Save the request file')
  await wallet(ownerWords)
  ok(!(await text()).includes('Show payment QR'), 'paying waits for the saved request file')
  await look('setup-pay')
  await press('Save the request file')
  await press('Show payment QR')
  await see('Test passed')
  await look('setup-pay-saved')
  await press('Sign in test wallet')
  await see('Switch the permission on')
  await see('Test passed')
  await look('setup-activate')
  await press('Activate')
  await see('Your booking key is active')
  await look('setup-done')
  ok(true, 'set up: paid, activated')

  // Book with the new key.
  await wallet(words)
  await press('Book an upgrade')
  await see('Which version should be installed?')
  await press('Algorand')
  await look('book-version')
  await press('Continue')
  await see('How long may the booking stay valid?')
  await look('book-time')
  await press('Review the booking')
  await see('Test passed')
  await look('book-review')
  await press('Sign in test wallet')
  await see('Start window:')
  await look('book-done')
  await press('Show my node')
  await see('Cancel the booking')
  await look('node')
  ok(true, 'booked')

  // Cancel it with the booking key.
  await press('Cancel the booking')
  await see('Which account will sign?')
  await look('cancel-who')
  await press('Review the cancellation')
  await see('Test passed')
  await look('cancel-review')
  await press('Sign in test wallet')
  await see('Your node will not install this version now')
  await press('Show my node')
  await see('No upgrade is booked')
  ok(true, 'cancelled')

  // Automatic upgrades, then skip one version.
  await press('Automatic upgrades')
  await see('Which versions may be booked for you?')
  await look('auto-accept')
  await press('Continue')
  await type('System, install type', '0')
  await look('auto-machine')
  await press('Review the setting')
  await see('Test passed')
  await look('auto-review')
  await press('Sign in test wallet')
  await see('Saved on-chain')
  await press('Show my node')
  await see('Skip one version')
  await press('Skip one version')
  await press('Algorand')
  await look('skip-version')
  await press('Review')
  await see('Test passed')
  await press('Sign in test wallet')
  await see('Your other automatic settings did not change')
  await press('Show my node')
  ok(true, 'automatic level set and one version skipped')

  // End the permission with the validator account; leave after paying and finish from the saved file.
  await press('End the permission')
  await see('Which permission should end?')
  await look('end-which')
  await wallet(ownerWords)
  await press('Continue')
  await press('Save the request file')
  await see('Test passed')
  await press('Sign in test wallet')
  await see('One more step: the key still works')
  await look('end-finish')
  await press('Leave this guide')
  await press('Continue a saved request')
  await look('resume-file')
  const files = [...new Bun.Glob('revoke-*.json').scanSync(work)]
  ok(files.length > 0, 'the request file was saved')
  const { root } = await cmd('DOM.getDocument')
  const { nodeId } = await cmd('DOM.querySelector', { nodeId: root.nodeId, selector: '#app input[type=file]' })
  await cmd('DOM.setFileInputFiles', { nodeId, files: [`${work}/${files[0]}`] })
  await see('Paid, but not finished')
  await see('Test passed')
  await press('End permission now')
  await see('The permission has ended')
  ok(true, 'ended, after leaving in the middle and opening the saved file')
  ok(errors.length === 0, `no page errors ${errors.join('; ')}`)
} finally {
  browser.kill()
  server.stop(true)
}
process.exit(0)
