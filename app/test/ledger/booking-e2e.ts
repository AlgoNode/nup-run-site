// Book → cancel on a private dev-mode ledger through the Validator view's own reader, builders and the file
// round trip (unsigned file → `goal clerk sign` → importSigned → submit), for native and Réti nodes, and the owner's
// cancel with empty grants. The ledger is the one tests/delegation-registry.sh (TEST_UNSIGNED_BOOKING=1) leaves
// running on port 4630 with DisableAPIAuth; the ids come from the env file it writes.
// Usage: ALGORAND_DATA=<node dir> bun test/ledger/booking-e2e.ts <env file>
const envFile = process.argv[2]
if (!envFile || !process.env.ALGORAND_DATA)
  throw new Error('usage: ALGORAND_DATA=… bun test/ledger/booking-e2e.ts <env>')
const env = Object.fromEntries(
  (await Bun.file(envFile).text())
    .trim()
    .split('\n')
    .map((l) => l.split('=') as [string, string]),
) as Record<string, string>
const need = (k: string): string =>
  env[k] ??
  (() => {
    throw new Error(`env lacks ${k}`)
  })()
const algodUrl = process.env.NUP_ALGOD ?? 'http://127.0.0.1:4630'
;(globalThis as Record<string, unknown>).__NUP__ = {
  network: 'private',
  label: 'private ledger',
  appId: env.gate,
  creator: need('owner'),
  algod: algodUrl,
  indexer: algodUrl,
  registry: env.registry,
  reti: env.reti,
  mirror: 'https://nup.run/m',
  updater: '0.5.6',
  local: false,
}

const { default: algosdk } = await import('algosdk')
const tx = await import('../../src/tx')
const { readChain, findNodes } = await import('../../src/validator/find')
const { bookingGroup, bookingInput, cancelGroup, cancelInput } = await import('../../src/validator/build')
const { liveSource } = await import('../../src/validator/source')
const { mkdtempSync } = await import('node:fs')

if (!process.env.TMPDIR) throw new Error('set TMPDIR to a scratch directory')
const work = mkdtempSync(`${process.env.TMPDIR}/nup-p4-e2e-`)
const src = liveSource(algodUrl)
const gate = Number(env.gate)

/** The TxFlow file path: download unsigned, sign elsewhere with goal, upload, check, submit. */
async function viaFile(name: string, txns: import('algosdk').Transaction[]) {
  const sim = await tx.simulate(txns)
  if (!sim.ok) throw new Error(`${name}: simulate refused: ${sim.failure}`)
  const unsigned = `${work}/${name}.txn`
  await Bun.write(unsigned, tx.exportUnsigned(txns))
  const p = Bun.spawnSync(['goal', 'clerk', 'sign', '-i', unsigned, '-o', `${unsigned}.signed`], { stderr: 'pipe' })
  if (p.exitCode !== 0) throw new Error(`${name}: goal clerk sign: ${p.stderr}`)
  const signed = tx.importSigned(new Uint8Array(await Bun.file(`${unsigned}.signed`).arrayBuffer()), txns)
  const r = await tx.submit(signed)
  console.log(`PASS ${name}: round ${r.round}, events ${sim.events.map((e) => e.name).join(', ') || 'none'}`)
}

async function node(query: string) {
  const chain = await readChain(src, gate)
  const nodes = await findNodes(src, chain, query)
  const n = nodes.find((x) => x.delegate === env.delegate && x.scopeOk)
  if (!n) throw new Error(`no node for ${query}`)
  return { chain, n }
}

async function book(query: string, requested: bigint, label: string) {
  const { chain, n } = await node(query)
  const release = chain.releases[0]
  if (!release) throw new Error('no approved release')
  const sp = await tx.suggested()
  const input = bookingInput(chain, n, { release, expiry: chain.gate.round + 500, requested }, Number(sp.minFee))
  await viaFile(label, bookingGroup(input, sp))
  const after = await node(query)
  if (!after.n.permit || !after.n.receipt) throw new Error(`${label}: no permit after booking`)
  console.log(
    `  permit window ${after.n.permit.start}..${after.n.permit.end} weight ${after.n.permit.weight}, deposit ${input.deposit}`,
  )
}

async function cancel(query: string, sender: string, label: string) {
  const { chain, n } = await node(query)
  const sp = await tx.suggested()
  await viaFile(label, cancelGroup(cancelInput(chain, n, sender, Number(sp.minFee)), sp))
  const after = await node(query)
  if (after.n.permit || after.n.receipt) throw new Error(`${label}: permit or receipt left after cancel`)
}

// Native: book (a replacement right after the reference run, which left a permit), cancel by B, book anew with
// a deposit, cancel by the member itself with empty grants.
await book(need('owner'), 0n, 'native-book')
await cancel(need('owner'), need('delegate'), 'native-cancel-by-delegate')
await book(need('owner'), 0n, 'native-book-with-deposit')
await cancel(need('owner'), need('owner'), 'native-cancel-by-member')
// Réti validator 1, node 1: book, cancel as the validator owner, book again with a deposit, cancel by B.
await book('1', 0n, 'reti-book')
await cancel('1', need('owner'), 'reti-cancel-by-owner')
await book('1', 0n, 'reti-book-with-deposit')
await cancel('1', need('delegate'), 'reti-cancel-by-delegate')
console.log(`PASS book → cancel for native and Réti on gate ${gate} (${algosdk.getApplicationAddress(gate)})`)

export {}
