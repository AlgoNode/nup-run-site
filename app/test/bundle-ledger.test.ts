// The operator's ask (nodeup/B090): "Make sure a governor can create a bundle manually". On a private dev-mode ledger
// running the NodeUp 0.5.8 gate program, admin seats create release bundles through the form's own code path
// (src/gov/bundle.ts: a local manifest file hashed here, derived version, digests and platform masks, flags from the
// three choices, the deposit shown before signing), the gate accepts them, and the Governance page's read path
// (readBoxes, the block scan, byVersion and the Versions panel) shows each bundle with its flags. Runs by itself, like
// gov-ledger.test.ts (same ledger recipe in its header):
//   NUP_DEV_RELEASE=<extracted NodeUp 0.5.8 release> NUP_LEDGER=http://127.0.0.1:4681 NUP_LEDGER_DATA=<node data dir>
//   NUP_LEDGER_BANK=<genesis address> NUP_LEDGER_WORK=<empty dir> bun test test/bundle-ledger.test.ts
// NUP_WRITE_FIXTURES=1 also writes test/fixtures/bundle-ledger.json (calls, boxes, state) for test/bundle.test.ts.
// Keys are generated here and live in memory only.
import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import algosdk from 'algosdk'
import { type LedgerEnv, ledgerEnv, stageGate } from './ledger/gate'
import { governance } from './ledger/governance'

const env = ledgerEnv()
const work = process.env.NUP_LEDGER_WORK
const run = !!(env && work)

const acct = () => algosdk.generateAccount()
const seats = [acct(), acct(), acct()]
const attester = acct()
const addr = (a: algosdk.Account) => a.addr.toString()
const keyOf = new Map([...seats, attester].map((a) => [addr(a), a.sk]))
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
const sha = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest('hex')

// A 5.1.1 manifest as release-version.sh writes it: three daemon binaries (darwin is universal), twelve keys.
const binaries = {
  linuxAmd64: sha('algod linux-amd64'),
  linuxArm64: sha('algod linux-arm64'),
  darwin: sha('algod darwin'),
}
const keys: [string, string][] = [
  ...['deb', 'rpm', 'archive', 'func'].map((k): [string, string] => [`linux-amd64-${k}`, binaries.linuxAmd64]),
  ...['deb', 'rpm', 'archive', 'func'].map((k): [string, string] => [`linux-arm64-${k}`, binaries.linuxArm64]),
  ...['darwin-amd64-archive', 'darwin-arm64-archive', 'darwin-amd64-func', 'darwin-arm64-func'].map(
    (k): [string, string] => [k, binaries.darwin],
  ),
]
const manifestJson = `${JSON.stringify({
  schema: 1,
  artifacts: Object.fromEntries(
    [...keys]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, d]) => [k, { version: '5.1.1', channel: 'stable', algod_sha256: d }]),
  ),
})}\n`

describe.skipIf(!run)('manual release bundles on a private ledger (NodeUp 0.5.8 gate)', () => {
  let appId = 0
  let first = 0
  let last = 0
  let b: typeof import('../src/gov/build')
  let bundle: typeof import('../src/gov/bundle')
  let tx: typeof import('../src/tx')
  let contract: typeof import('../src/contract')
  let manifestPath = ''

  async function send(txns: algosdk.Transaction[]): Promise<number> {
    const signed = txns.map((t) => algosdk.signTransaction(t, keyOf.get(t.sender.toString()) as Uint8Array).blob)
    const { txid } = await tx.algod.sendRawTransaction(signed).do()
    last = Number((await algosdk.waitForConfirmation(tx.algod, txid, 8)).confirmedRound)
    return last
  }

  beforeAll(async () => {
    const staged = await stageGate(env as LedgerEnv, seats.map(addr), [...seats, attester].map(addr))
    appId = staged.appId
    first = Number((await staged.algod.status().do()).lastRound)
    b = await import('../src/gov/build')
    bundle = await import('../src/gov/bundle')
    tx = await import('../src/tx')
    contract = await import('../src/contract')
    // A majority names the automated attester (early threshold 1).
    for (const seat of seats.slice(0, 2))
      await send((await b.build({ method: 'setAutoAttesters', args: [[addr(attester)], 1n] }, addr(seat))).txns)
    // The governor's manifest is a file on their disk, not on the mirror.
    manifestPath = join(work as string, 'manifest-5.1.1.json')
    await Bun.write(manifestPath, manifestJson)
  }, 60_000)

  test('a seat creates a bundle from a local manifest file with flags critical and consensus upgrade', async () => {
    const bytes = new Uint8Array(await Bun.file(manifestPath).arrayBuffer())
    const m = await bundle.localManifest(bytes)
    expect(hex(m.manifest)).toBe(sha(manifestJson))
    expect(m.version).toBe('5.1.1')
    expect(m.digests.map((d) => [hex(d.digest), d.mask])).toEqual(
      [
        [binaries.linuxAmd64, 0x55n],
        [binaries.linuxArm64, 0xaan],
        [binaries.darwin, 0xf00n],
      ].sort(([a], [c]) => ((a as string) < (c as string) ? -1 : 1)),
    )
    // The local manifest is not on the mirror: a warning in the form, not a stop.
    expect(await bundle.onMirror(m.manifest)).not.toBe('yes')
    const flags = bundle.bundleFlags({ critical: true, consensus: true, binaryOnly: false })
    expect(flags).toBe(3)
    expect(await bundle.bundlesOf(m.manifest)).toEqual([])
    expect(bundle.bundleRefusal(flags, true, [])).toBeNull()
    const cost = await bundle.bundleCost(m, flags)
    expect(cost).toEqual({ deposit: 73_700, newEarly: 0 })
    const review = await b.build(bundle.bundleAction(m, flags), addr(seats[0] as algosdk.Account))
    expect(review.refusal).toBeUndefined()
    expect(review.txns[0]?.payment?.amount).toBe(73_700n)
    expect(review.summary.find(([k]) => k === 'Release flags')?.[1]).toBe('3 (critical, consensus upgrade)')
    const sim = await tx.simulate(review.txns)
    expect(sim.failure).toBeUndefined()
    const e = sim.events.find((x) => x.name === 'ReleaseProposed')
    expect(e?.args.field8).toBe(3n)
    await send(review.txns)
    // The gate holds the bundle under p ‖ manifest ‖ flags.
    const [onChain] = await bundle.bundlesOf(m.manifest)
    expect(onChain).toMatchObject({ flags: 3, version: '5.1.1', masks: m.digests.map((d) => d.mask) })
    // A repeat with the same flags is refused before signing and by the gate.
    const again = await b.build(bundle.bundleAction(m, flags), addr(seats[1] as algosdk.Account))
    expect(again.refusal).toContain('manifest already proposed')
    expect((await tx.simulate(again.txns)).failure).toContain('manifest already proposed')
  })

  test('another seat adds a binary-only bundle of the same manifest; the attester may not', async () => {
    const m = await bundle.localManifest(new Uint8Array(await Bun.file(manifestPath).arrayBuffer()))
    const flags = bundle.bundleFlags({ critical: false, consensus: false, binaryOnly: true })
    expect(flags).toBe(5)
    const existing = await bundle.bundlesOf(m.manifest)
    expect(existing.map((p) => p.flags)).toEqual([3])
    expect(bundle.bundleRefusal(flags, false, existing)).toBe('binary-only needs a critical flag and an admin seat')
    const refused = await b.build(bundle.bundleAction(m, flags), addr(attester))
    expect((await tx.simulate(refused.txns)).failure).toContain('binary-only needs a critical flag and an admin seat')
    expect(bundle.bundleRefusal(flags, true, existing)).toBeNull()
    // Every listed binary gets an early record, blocked and marked binary-only: 32,900 each.
    const cost = await bundle.bundleCost(m, flags)
    expect(cost).toEqual({ deposit: 73_700 + 3 * 32_900, newEarly: 3 })
    const review = await b.build(bundle.bundleAction(m, flags), addr(seats[1] as algosdk.Account))
    expect(review.txns[0]?.payment?.amount).toBe(BigInt(cost.deposit))
    const sim = await tx.simulate(review.txns)
    expect(sim.failure).toBeUndefined()
    await send(review.txns)
    expect((await bundle.bundlesOf(m.manifest)).map((p) => p.flags)).toEqual([3, 5])
  })

  test('two seats approve one binary of the critical bundle; the release box carries its flags and mask', async () => {
    const m = await bundle.localManifest(new Uint8Array(await Bun.file(manifestPath).arrayBuffer()))
    const target = m.digests.find((d) => hex(d.digest) === binaries.linuxAmd64)?.digest as Uint8Array
    for (const s of seats.slice(0, 2)) {
      const r = await b.build({ method: 'approveRelease', args: [target, m.manifest, 3] }, addr(s))
      expect(r.refusal).toBeUndefined()
      const sim = await tx.simulate(r.txns)
      expect(sim.failure).toBeUndefined()
      await send(r.txns)
    }
    const [release] = await b.approvedReleases()
    expect(release).toMatchObject({ manifest: m.manifest, flags: 3 })
    const { boxValue } = await import('../src/chain')
    const box = contract.decodeReleaseBox(
      contract.releaseKey(target),
      (await boxValue(appId, contract.releaseKey(target))) as Uint8Array,
    )
    expect(box).toMatchObject({ flags: 3, version: '5.1.1', mask: 0x55n })
  })

  test('Governance shows both bundles with their flags, the approval and the closed early paths', async () => {
    const { readBoxes } = await import('../src/read/boxes')
    const { TimeTravelSource } = await import('../src/read/source')
    const { application } = await import('../src/chain')
    const boxes = await readBoxes(appId)
    const calls = await new TimeTravelSource(appId).scan(first, last)
    const params = (await application(appId)).params
    const out = await governance(boxes, calls, params, last)
    expect(out.html).toContain('critical')
    expect(out.html).toContain('consensus upgrade')
    expect(out.html).toContain('binary-only release, source code delayed')
    if (process.env.NUP_WRITE_FIXTURES === '1') {
      const enc = (v: unknown): unknown =>
        v instanceof Uint8Array
          ? { b64: Buffer.from(v).toString('base64') }
          : Array.isArray(v)
            ? v.map(enc)
            : v && typeof v === 'object'
              ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)]))
              : v
      const names = (
        (await (await fetch(`${env?.ledger}/v2/applications/${appId}/boxes`)).json()) as { boxes: { name: string }[] }
      ).boxes.map((x) => x.name)
      const values = Object.fromEntries(
        await Promise.all(
          names.map(async (n) => {
            const r = (await (
              await fetch(`${env?.ledger}/v2/applications/${appId}/box?name=${encodeURIComponent(`b64:${n}`)}`)
            ).json()) as { value: string }
            return [n, r.value] as const
          }),
        ),
      )
      await Bun.write(
        join(import.meta.dir, 'fixtures', 'bundle-ledger.json'),
        `${JSON.stringify({ appId, round: last, seats: seats.map(addr), params, boxes: values, calls: enc(calls) }, null, 1)}\n`,
      )
    }
  })
})
