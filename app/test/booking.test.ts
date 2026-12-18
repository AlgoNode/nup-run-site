// The operator's ask for the Validator panel: "approve/schedule upgrade, cancel". Here: the booking group the SPA
// builds from chain state is byte-identical to what `updater.sh booking-request` (NodeUp 0.5.14) wrote for the same
// node, release, expiry and window. The fixtures were captured on a private dev-mode ledger running the release's
// gate, delegation registry and Réti test registry (tests/delegation-registry.sh with TEST_UNSIGNED_BOOKING=1): the
// CLI's unsigned file next to every app and box it read. goal adds a random 8-byte note to each transaction; the
// test passes the CLI's notes in, so every other byte (fields, fee, references, access-list order, group ID) must
// match. Recaptured for 0.5.14 (format 5 gate: 56-byte receipts, 4 extra pages; its suite books with --expiry 8000,
// since format 4 refuses a manual booking that may expire before its window) with a dump hook in a scratch copy of
// the release's tests/unsigned-booking.sh, called just before the CLI's file is signed (fixture_dump in
// test/ledger/capture.sh; first done for 0.5.11 in B121); `level` is the first set-level opt-in of the same suite.
// state.json holds every box of the gate, delegation registry and Réti test registry at that moment. The private
// ledger ran in its own PID namespace (the updater refuses to run next to another algod).
import { expect, test } from 'bun:test'
import algosdk from 'algosdk'
import { b64, itob, utf8 } from '../src/chain'
import { cfg } from '../src/config'
import { earlyKey, releaseKey } from '../src/contract'
import { exportUnsigned, splitFile } from '../src/tx'
import { bookingGroup, bookingInput, cancelGroup, cancelInput, Refusal, stale } from '../src/validator/build'
import { type Chain, findNodes, readChain } from '../src/validator/find'
import { decodePermit, markerKey, markerKeys, permitDeposit } from '../src/validator/layout'
import { levelGroup } from '../src/validator/level'
import type { Source } from '../src/validator/source'

const dir = `${import.meta.dir}/fixtures/booking`
const env = Object.fromEntries(
  (await Bun.file(`${dir}/env`).text())
    .trim()
    .split('\n')
    .map((l) => l.split('=') as [string, string]),
)

interface Dump {
  apps: Record<string, { app: { params: import('../src/chain').AppParams }; boxes: Record<string, string> }>
}

async function fixture(kind: string) {
  const state = (await Bun.file(`${dir}/${kind}/state.json`).json()) as Dump
  const params = await Bun.file(`${dir}/${kind}/params.json`).json()
  const cli = new Uint8Array(await Bun.file(`${dir}/${kind}/cli.txn`).arrayBuffer())
  const toB64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
  const src: Source = {
    round: async () => params['last-round'],
    time: async () => 0,
    app: async (id) => {
      const a = state.apps[String(id)]
      if (!a) throw new Error(`no app ${id} in fixture`)
      return a.app.params
    },
    box: async (id, name) => {
      const v = state.apps[String(id)]?.boxes[toB64(name)]
      return v ? b64(v) : null
    },
    boxNames: async (id) => Object.keys(state.apps[String(id)]?.boxes ?? {}).map(b64),
    stake: async () => 0n,
    onlineStake: async () => 0n,
  }
  const sp: algosdk.SuggestedParams = {
    flatFee: true,
    fee: 0n,
    minFee: BigInt(params['min-fee']),
    firstValid: BigInt(params['last-round']),
    lastValid: BigInt(params['last-round']) + 1000n,
    genesisID: params['genesis-id'],
    genesisHash: b64(params['genesis-hash']),
  }
  const cliTxns = splitFile(cli).map((b) => algosdk.decodeSignedTransaction(b))
  return { src, sp, cli, notes: cliTxns.map((s) => s.txn.note), minFee: Number(params['min-fee']) }
}

async function build(kind: string, query: string, requested: bigint) {
  const f = await fixture(kind)
  const chain: Chain = await readChain(f.src, Number(env.gate))
  const nodes = await findNodes(f.src, chain, query)
  const node = nodes.find((n) => n.delegate === env.delegate)
  if (!node) throw new Error(`no node for ${query}`)
  const release = chain.releases.find((r) => Buffer.from(r.target).toString('hex') === env.target)
  if (!release) throw new Error('release not found')
  // The release suite's --expiry 8000.
  const input = bookingInput(chain, node, { release, expiry: 8000, requested }, f.minFee)
  const notes = f.notes as Uint8Array[]
  const previous = cfg.appId
  try {
    cfg.appId = Number(env.gate)
    return { f, chain, node, input, file: exportUnsigned(bookingGroup(input, f.sp, notes)) }
  } finally {
    cfg.appId = previous
  }
}

test('native first booking matches the CLI file byte for byte (no deposit after the opt-in, bookNative, mode 0)', async () => {
  const { f, node, input, file } = await build('native', env.owner as string, 0n)
  expect(node.scopeOk).toBe(true)
  // The release's suite opts in with set-level first, which pays the level record, permit, receipt and marker
  // (2500+400·(33+233) + 2500+400·(34+56) + 22,100 = 169,500; format 4's 56-byte receipt adds 16,000); the receipt
  // stays, so the first manual booking pays nothing.
  expect(permitDeposit('native', 1)).toBe(169_500)
  expect(node.level?.level).toBe(1) // set-level --level critical
  expect(input.deposit).toBe(0)
  expect(input.mode).toBe(0)
  expect(Buffer.from(file).toString('hex')).toBe(Buffer.from(f.cli).toString('hex'))
})

test('priority replacement reuses the permit (no deposit) and matches the CLI file', async () => {
  const { f, input, file } = await build('renewal', env.delegate as string, 1n)
  expect(input.deposit).toBe(0)
  expect(Buffer.from(file).toString('hex')).toBe(Buffer.from(f.cli).toString('hex'))
})

test('Réti first booking matches the CLI file (173,100 deposit, bookReti, registry resources, marker)', async () => {
  const { f, node, input, file } = await build('reti', '1', 0n)
  expect(node.reti?.node).toBe(1)
  expect(node.reti?.owner).toBe(env.owner as string)
  // The CLI's display: "Permit deposit 173100 microAlgos" = 2500+400·(17+289) + 2500+400·(18+56) + 16,100.
  expect(input.deposit).toBe(173_100)
  expect(input.deposit).toBe(permitDeposit('reti', 1))
  expect(Buffer.from(file).toString('hex')).toBe(Buffer.from(f.cli).toString('hex'))
})

test('refuses an unapproved release, an expiry beyond 60,000 rounds or past a grant', async () => {
  const f = await fixture('native')
  const chain = await readChain(f.src, Number(env.gate))
  const [node] = await findNodes(f.src, chain, env.owner as string)
  if (!node) throw new Error('no node')
  const release = chain.releases[0]
  if (!release) throw new Error('no release')
  const unapproved = { ...release, approvalId: new Uint8Array(32) }
  expect(() => bookingInput(chain, node, { release: unapproved, expiry: 800, requested: 0n }, 1000)).toThrow(Refusal)
  expect(() => bookingInput(chain, node, { release, expiry: chain.gate.round + 60_001, requested: 0n }, 1000)).toThrow(
    'at most 60,000',
  )
  const held = { ...release, heldBy: [{ holder: env.owner as string, until: 99n }] }
  expect(() => bookingInput(chain, node, { release: held, expiry: 800, requested: 0n }, 1000)).toThrow('on hold')
  expect(() => bookingInput(chain, node, { release, expiry: 1_000_000, requested: 0n }, 1000)).toThrow()
})

// Release tiers (0.5.8): bookNative/bookReti take a mode. 0 for an approved release, 1 for a release open early (no
// approval yet; the call references e‖target), 2 for an approved binary-only release, only with the delegate's
// acknowledgement (GOVERNANCE.md, "Binary-only releases").
test('booking modes: early needs an open record, binary-only needs the acknowledgement', async () => {
  const f = await fixture('native')
  const chain = await readChain(f.src, Number(env.gate))
  const [node] = await findNodes(f.src, chain, env.owner as string)
  const release = chain.releases[0]
  if (!node || !release) throw new Error('no node or release')
  expect(chain.gate.tiers).toBe(true)
  expect([release.flags, release.version, release.early]).toEqual([0, '5.1.1', undefined])
  expect(bookingInput(chain, node, { release, expiry: 800, requested: 0n }, 1000).mode).toBe(0)
  const binaryOnly = { ...release, flags: 5 }
  const both = { ...chain, releases: [binaryOnly] }
  expect(() => bookingInput(both, node, { release: binaryOnly, expiry: 800, requested: 0n }, 1000)).toThrow(
    'binary-only release needs acknowledgement',
  )
  const ack = bookingInput(both, node, { release: binaryOnly, expiry: 800, requested: 0n, acknowledged: true }, 1000)
  expect(ack.mode).toBe(2)
  const app = bookingGroup(ack, f.sp).at(-1) as algosdk.Transaction
  expect(Array.from(app.applicationCall?.appArgs.at(-1) as Uint8Array)).toEqual([2])
  const zero = new Uint8Array(32)
  const closed = { ...release, approvalId: zero, early: { kind: 'closed' as const, vouches: 0, needed: 1 } }
  expect(() => bookingInput(chain, node, { release: closed, expiry: 800, requested: 0n }, 1000)).toThrow(
    'release not open early',
  )
  const open = { ...closed, early: { kind: 'open' as const, vouches: 1, needed: 1 } }
  const early = bookingInput(chain, node, { release: open, expiry: 800, requested: 0n }, 1000)
  expect(early.mode).toBe(1)
  const call = bookingGroup(early, f.sp).at(-1) as algosdk.Transaction
  expect(Array.from(call.applicationCall?.appArgs.at(-1) as Uint8Array)).toEqual([1])
  const refs = (call.applicationCall?.access ?? []).flatMap((r) =>
    r.box ? [Buffer.from(r.box.name).toString('hex')] : [],
  )
  const hexOf = (b: Uint8Array) => Buffer.from(b).toString('hex')
  expect(refs.slice(-2)).toEqual([hexOf(earlyKey(release.target)), hexOf(releaseKey(release.target))])
})

test('cancel: B with grants, a member alone with empty grants, Réti owner with the permit grant', async () => {
  const f = await fixture('reti')
  const chain = await readChain(f.src, Number(env.gate))
  const [native] = await findNodes(f.src, chain, env.owner as string)
  if (!native?.permit) throw new Error('native permit missing')
  const byB = cancelGroup(cancelInput(chain, native, env.delegate as string, 1000), f.sp)
  const m = algosdk.ABIMethod.fromSignature('cancel(byte[],byte[])void')
  const t = byB[0] as algosdk.Transaction
  expect(t.applicationCall?.appArgs[0]).toEqual(m.getSelector())
  expect(t.fee).toBe(2000n)
  const byOwner = cancelGroup(cancelInput(chain, native, env.owner as string, 1000), f.sp)[0] as algosdk.Transaction
  const grantsArg = byOwner.applicationCall?.appArgs[2] as Uint8Array
  expect(Array.from(grantsArg)).toEqual([0, 0])
  // The 3,200-byte calendar needs four 1,024-byte box quotas.
  expect(byOwner.applicationCall?.access.filter((r) => r.box).length).toBeGreaterThanOrEqual(4)
  // The fixture was captured before the Réti booking confirmed: give the node a live permit for the approved release
  // (this cycle, kind 0, expiry 8000, a window ending after the fixture's time), so the gate checks who cancels.
  const found = (await findNodes(f.src, chain, '1'))[0]
  if (!found?.reti) throw new Error('Réti node missing')
  const release = chain.releases[0]
  if (!release) throw new Error('no release')
  const bytes = new Uint8Array(289)
  bytes.set(release.target, 0)
  bytes.set(release.approvalId, 32)
  bytes.set(itob(8000), 96)
  bytes.set(itob(chain.gate.cycle), 104)
  bytes.set(itob(chain.gate.time + 3600), 153)
  bytes.set(found.reti.slots, 169)
  bytes.set(found.grants[0]?.id as Uint8Array, 257)
  const reti = { ...found, permit: decodePermit(bytes, true) }
  expect(stale(chain, reti.permit as NonNullable<typeof reti.permit>)).toBe(false)
  const owner = cancelGroup(cancelInput(chain, reti, env.owner as string, 1000), f.sp)[0] as algosdk.Transaction
  expect(owner.applicationCall?.appArgs[0]).toEqual(
    algosdk.ABIMethod.fromSignature('cancelReti(uint64,uint64,byte[24],byte[32])void').getSelector(),
  )
  expect(() => cancelInput(chain, reti, 'SOMEONE-ELSE', 1000)).toThrow()
  expect(owner.fee).toBe(2000n)
  const byDelegate = cancelGroup(cancelInput(chain, reti, `${reti.permit?.delegate}`, 1000), f.sp)[0]
  expect(byDelegate?.fee).toBe(4000n)
  // Format 4: a stale booking (here one of an earlier pause cycle) anyone may cancel; the gate then checks no grant and
  // calls no registry, so the call names neither registry and pays no inner fee.
  const old = { ...reti, permit: { ...(reti.permit as NonNullable<typeof reti.permit>), cycle: chain.gate.cycle + 2n } }
  const anyone = cancelInput(chain, old, env.pool as string, 1000)
  expect(anyone.stale).toBe(true)
  const swept = cancelGroup(anyone, f.sp)[0] as algosdk.Transaction
  expect(swept.fee).toBe(1000n)
  expect(swept.applicationCall?.access.some((r) => r.appIndex !== undefined)).toBe(false)
})

test('ARC-28 event selectors hash the bare signature (GateOpened = 0x157fb99b, as the gate TEAL emits)', async () => {
  const { decodeEvent } = await import('../src/tx')
  const log = new Uint8Array(84)
  log.set([0x15, 0x7f, 0xb9, 0x9b])
  expect(decodeEvent(log)?.name).toBe('GateOpened')
})

// Live, read-only (NUP_LIVE=1): the build's gate (mainnet 3814814814) and its delegation registry. Their grants are
// found and their scope verified; B's cancel simulates (GateCancelled); a booking of an unknown release simulates up
// to the gate's release check. Nothing is submitted. Until a node grants to the gate there is nothing to find.
test.skipIf(process.env.NUP_LIVE !== '1')(
  'live gate: find the registry grants, simulate B cancel and a booking',
  async () => {
    const { liveSource } = await import('../src/validator/source')
    const tx = await import('../src/tx')
    const src = liveSource()
    const chain = await readChain(src, Number(cfg.appId))
    expect(chain.gate.program.kind).toBe('current')
    expect(chain.gate.registryPinned).toBe('current')
    expect(chain.gate.tiers).toBe(true)
    // Format 5: 8,551 + 4 program bytes, 363 above 8,192.
    expect(chain.gate.excess).toBe(363)
    if (!chain.grants.length) {
      console.log(`registry ${chain.gate.delegation} has no grants yet: booking simulation skipped`)
      return
    }
    const owner = chain.grants[0]?.owner as string
    const nodes = await findNodes(src, chain, owner)
    expect(nodes.length).toBeGreaterThan(0)
    const node = nodes[0]
    if (!node?.delegate) throw new Error('no node')
    expect(node.scopeOk).toBe(true)
    const sp = await tx.suggested()
    // A live (not stale) booking of the approved release, if any, so the gate checks B's grants.
    const approved = chain.releases.find((r) => !r.early)
    const permit = {
      target: approved?.target ?? new Uint8Array(32),
      approvalId: approved?.approvalId ?? new Uint8Array(32),
      kind: 0,
      cycle: chain.gate.cycle,
      until: BigInt(chain.gate.round + 2000),
      start: BigInt(chain.gate.time + 3000),
      end: BigInt(chain.gate.time + 3300),
      grants: node.grants.map((g) => g?.id),
      delegate: node.delegate,
    }
    const booked = { ...node, permit: permit as never }
    const cancel = await tx.simulate(cancelGroup(cancelInput(chain, booked, node.delegate, Number(sp.minFee)), sp))
    expect(cancel.ok).toBe(true)
    expect(cancel.events.map((e) => e.name)).toEqual(['GateCancelled'])
    const fake = {
      target: new Uint8Array(32).fill(7),
      approvalId: new Uint8Array(32),
      manifest: new Uint8Array(32),
      flags: 0,
      version: '5.1.1',
      mask: 1n,
      heldBy: [],
    }
    expect(() =>
      bookingInput(chain, node, { release: fake, expiry: chain.gate.round + 100, requested: 0n }, 1000),
    ).toThrow('not approved')
    const input = bookingInput(
      { ...chain, releases: [fake] },
      node,
      { release: fake, expiry: chain.gate.round + 100, requested: 0n },
      Number(sp.minFee),
    )
    const book = await tx.simulate(bookingGroup(input, sp))
    expect(book.failure).toStartWith('unknown release')
  },
  60_000,
)

test('automatic levels pay the exact outstanding deposits and preserve a decline across level changes', async () => {
  for (const [kind, query, total] of [
    // Level record + permit + 56-byte receipt + markers: 68,500 + 169,500 (native), 62,100 + 173,100 (Réti).
    ['native', env.owner as string, 238000],
    ['reti', '1', 235200],
  ] as const) {
    const { chain, node, f } = await build(kind, query, 0n)
    const blank = { ...node, level: null, receipt: null }
    const first = levelGroup(chain, blank, { level: 1, platform: 4 }, f.sp)
    expect(first.deposit).toBe(total)
    expect(first.txns[0]?.payment?.amount).toBe(BigInt(total))
    expect(first.txns[0]?.payment?.receiver.toString()).toBe(algosdk.getApplicationAddress(chain.gate.id).toString())
    expect(first.txns[1]?.fee).toBe(20000n)
    expect(first.txns[0]?.group).toEqual(first.txns[1]?.group)
    expect(first.txns.every((t) => t.sender.toString() === node.delegate && !t.rekeyTo)).toBe(true)
    expect(() => levelGroup(chain, blank, { decline: '00'.repeat(32) }, f.sp)).toThrow('set a level')
    expect(() => levelGroup(chain, blank, { level: 4, platform: 4 }, f.sp)).toThrow('invalid level')
    expect(() => levelGroup(chain, blank, { level: 1, platform: 99 }, f.sp)).toThrow('platform')
    expect(() => levelGroup(chain, { ...blank, grants: [null] }, { level: 1, platform: 4 }, f.sp)).toThrow('renew')
    expect(() => levelGroup(chain, blank, { level: 1, platform: 4 }, { ...f.sp, minFee: 999999n })).toThrow(
      'network fee',
    )
  }
  const { chain, node, f } = await build('native', env.owner as string, 0n)
  expect(() => levelGroup(chain, node, { decline: 'f'.repeat(63) }, f.sp)).toThrow('64-digit')
  const declined = levelGroup(chain, node, { decline: 'ab'.repeat(32) }, f.sp)
  expect(declined.txns).toHaveLength(1)
  expect(declined.txns[0]?.applicationCall?.appArgs.slice(6)).toEqual([
    Uint8Array.of(1),
    Uint8Array.of(4),
    new Uint8Array(32).fill(0xab),
  ])
  if (!node.level) throw new Error('expected a level')
  const known = { ...node, level: { ...node.level, declined: declined.declined } }
  const manual = levelGroup(chain, known, { level: 0, platform: 4 }, f.sp)
  expect(manual.removing).toBe(false)
  expect(manual.declined).toEqual(declined.declined)
  const clear = levelGroup(chain, { ...known, level: { ...known.level, level: 0 } }, { decline: '0'.repeat(64) }, f.sp)
  expect(clear.removing).toBe(true)
  expect(clear.deposit).toBe(0)
})

// The first set-level opt-in (B088) is byte-identical to the CLI's group: one payment of the level record, permit,
// receipt and marker (68,500 + 169,500 = 238,000, the CLI's display) and setLevel with the marker after the calendar.
test('first set-level opt-in matches the CLI file byte for byte (238,000 deposit, marker reference)', async () => {
  const f = await fixture('level')
  const chain = await readChain(f.src, Number(env.gate))
  const node = (await findNodes(f.src, chain, env.owner as string)).find((n) => n.delegate === env.delegate)
  if (!node) throw new Error('no node')
  expect(node.level).toBe(null)
  expect(node.receipt).toBe(null)
  const previous = cfg.appId
  try {
    cfg.appId = Number(env.gate)
    // updater.sh set-level --level critical on linux-amd64-systemd (platform bit 4).
    const r = levelGroup(chain, node, { level: 1, platform: 4 }, f.sp, f.notes as Uint8Array[])
    expect(r.deposit).toBe(238_000)
    expect(Buffer.from(exportUnsigned(r.txns)).toString('hex')).toBe(Buffer.from(f.cli).toString('hex'))
  } finally {
    cfg.appId = previous
  }
})

// What NodeUp 0.5.8's builder (format 2) sent: no marker references and no marker rent. Against a format 3 or later
// gate these groups are not the CLI's, and the gate's deposit check (prepay with markers) refuses the payment.
test('format 2 groups no longer match a format 5 gate (marker references and marker rent)', async () => {
  const hexOf = (b: Uint8Array) => Buffer.from(b).toString('hex')
  for (const [kind, query, rent] of [
    ['native', env.owner as string, 22_100],
    ['reti', '1', 16_100],
  ] as const) {
    const { f, input, node } = await build(kind, query, 0n)
    const markers = markerKeys(node.kind, node.key, node.members)
    expect(markers).toEqual(kind === 'reti' ? [markerKey(node.key)] : node.members.map(markerKey))
    const app = bookingGroup(input, f.sp).at(-1) as algosdk.Transaction
    const boxes = (app.applicationCall?.access ?? []).flatMap((r) => (r.box ? [hexOf(r.box.name)] : []))
    for (const m of markers) expect(boxes).toContain(hexOf(m))
    // The marker follows the calendar box, as lib/booking-request.sh request_context lists it.
    expect(boxes.indexOf(hexOf(markers[0] as Uint8Array))).toBe(boxes.indexOf(hexOf(utf8('calendar'))) + 1)
    const old = { ...input, markers: [], deposit: input.deposit ? input.deposit - rent : 0 }
    const previous = cfg.appId
    try {
      cfg.appId = Number(env.gate)
      expect(hexOf(exportUnsigned(bookingGroup(old, f.sp, f.notes as Uint8Array[])))).not.toBe(hexOf(f.cli))
    } finally {
      cfg.appId = previous
    }
    // Permit and 56-byte receipt alone (format 4 and later).
    expect(permitDeposit(kind, 1) - rent).toBe(kind === 'reti' ? 157_000 : 147_400)
  }
})

// Four or five accounts: lib/booking-request.sh moves the markers into a resources() call at the front of the group
// (fee one minimum fee, the markers as its access list), keeps the deposit right before the call, and the call lists
// no marker. The deposit then prepays 22,100 per account.
test('four- and five-account nodes carry their markers in a resources() call before the deposit', async () => {
  const hexOf = (b: Uint8Array) => Buffer.from(b).toString('hex')
  const { f, input } = await build('native', env.owner as string, 0n)
  for (const count of [3, 4, 5]) {
    const members = Array.from({ length: count }, (_, k) => new Uint8Array(32).fill(k + 1))
    const markers = members.map(markerKey)
    const deposit = permitDeposit('native', count)
    expect(deposit).toBe(5000 + 400 * (66 + 226 + 32 + 32 * count) + 22_100 * count)
    const txns = bookingGroup({ ...input, members, markers, deposit }, f.sp)
    const boxesOf = (t: algosdk.Transaction | undefined) =>
      (t?.applicationCall?.access ?? []).flatMap((r) => (r.box ? [hexOf(r.box.name)] : []))
    const app = txns.at(-1) as algosdk.Transaction
    expect(txns.at(-2)?.payment?.amount).toBe(BigInt(deposit))
    if (count === 3) {
      expect(txns).toHaveLength(2)
      expect(boxesOf(app)).toEqual(expect.arrayContaining(markers.map(hexOf)))
      continue
    }
    expect(txns).toHaveLength(3)
    const resources = txns[0] as algosdk.Transaction
    expect(resources.applicationCall?.appArgs).toEqual([
      algosdk.ABIMethod.fromSignature('resources()void').getSelector(),
    ])
    expect(resources.applicationCall?.appIndex).toBe(BigInt(env.gate as string))
    expect(resources.fee).toBe(1000n)
    expect(resources.genesisID).toBe(app.genesisID)
    expect(boxesOf(resources)).toEqual(markers.map(hexOf))
    expect(boxesOf(app).some((b) => b.startsWith('6d'))).toBe(false)
    expect(new Set(txns.map((t) => hexOf(t.group as Uint8Array))).size).toBe(1)
  }
})

test('cancel lists the format 3 markers the gate rewrites for an unstarted booking', async () => {
  const hexOf = (b: Uint8Array) => Buffer.from(b).toString('hex')
  const f = await fixture('reti')
  const chain = await readChain(f.src, Number(env.gate))
  const [native] = await findNodes(f.src, chain, env.owner as string)
  if (!native?.permit) throw new Error('native permit missing')
  const t = cancelGroup(cancelInput(chain, native, env.delegate as string, 1000), f.sp)[0] as algosdk.Transaction
  const boxes = (t.applicationCall?.access ?? []).flatMap((r) => (r.box ? [hexOf(r.box.name)] : []))
  for (const m of native.members) expect(boxes).toContain(hexOf(markerKey(m)))
  expect(t.applicationCall?.access.length).toBeLessThanOrEqual(16)
})
