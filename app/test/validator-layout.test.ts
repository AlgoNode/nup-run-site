// Decoders of the Validator view against the release's vectors and the private-ledger capture: the calendar box,
// permit and receipt the gate wrote for the CLI's first native booking, the Réti grant scope vector the CLI's own
// test uses (tests/fixtures/reti-enrollment-scope.json), hold entries, a multi-member native node whose text and
// byte orders differ, and a signed file carrying a signature kind algosdk does not model.
import { expect, test } from 'bun:test'
import { decode, encode } from 'algorand-msgpack'
import algosdk from 'algosdk'
import { address, b64, concat, hex, itob, utf8 } from '../src/chain'
import { activeHolds, decodeCalendar, decodeHoldTable } from '../src/contract'
import { exportUnsigned, importSigned, splitFile } from '../src/tx'
import { bookingGroup, bookingInput } from '../src/validator/build'
import { findNodes, readChain } from '../src/validator/find'
import {
  decodePermit,
  decodeReceipt,
  nativeKey,
  nativeScope,
  publicKey,
  receiptKey,
  retiScope,
  weightText,
} from '../src/validator/layout'
import type { Source } from '../src/validator/source'

const dir = `${import.meta.dir}/fixtures/booking`
type Dump = {
  apps: Record<string, { app: { params: import('../src/chain').AppParams }; boxes: Record<string, string> }>
}
const state = (await Bun.file(`${dir}/renewal/state.json`).json()) as Dump
const env = Object.fromEntries(
  (await Bun.file(`${dir}/env`).text())
    .trim()
    .split('\n')
    .map((l) => l.split('=') as [string, string]),
) as Record<string, string>
const box = (app: string, name: Uint8Array) => {
  const v = state.apps[app]?.boxes[Buffer.from(name).toString('base64')]
  return v ? b64(v) : null
}

test('permit, receipt and calendar of the confirmed first native booking', () => {
  const key = nativeKey([publicKey(env.owner as string)])
  const permit = decodePermit(box(env.gate as string, key) as Uint8Array, false)
  if (!permit) throw new Error('no permit')
  expect(hex(permit.target)).toBe(env.target as string)
  expect(permit.delegate).toBe(env.delegate as string)
  expect(permit.grants.map(address)).toEqual([env.grant as string])
  expect(permit.until).toBe(8000n)
  expect(permit.weight > 1_000_000n).toBe(true) // small-validator start
  const receipt = decodeReceipt(box(env.gate as string, receiptKey(key)) as Uint8Array)
  expect(receipt?.start).toBe(permit.start)
  const hours = decodeCalendar(box(env.gate as string, utf8('calendar')), Number(permit.start) - 3600)
  const h = hours.find((x) => x.hour === Math.floor(Number(permit.start) / 3600))
  expect(h?.starts).toBe(1)
  expect(h?.minutes).toEqual([Math.floor(Number(permit.start) / 60) % 60])
})

test('Réti scope matches the CLI vector (gate 9, validator 1, node 2, pools 100 and 101)', async () => {
  const v = await Bun.file(`${import.meta.dir}/release/reti-enrollment-scope.json`).json()
  const slots = concat([itob(100), itob(101), itob(0)])
  expect(hex(retiScope(9, 1, 2, slots))).toBe(v.scope)
})

test('hold entries: only those running past the round count', () => {
  const a = publicKey(env.owner as string)
  const b = publicKey(env.delegate as string)
  const table = concat([a, itob(100), b, itob(500)])
  expect(activeHolds(decodeHoldTable(table), 200)).toEqual([{ holder: env.delegate as string, until: 500n }])
  expect(activeHolds(decodeHoldTable(new Uint8Array()), 1)).toEqual([])
})

test.skipIf(!!process.env.NUP_DEV_RELEASE)(
  'two-member native node: members in byte order, account references in text order',
  async () => {
    // A key starting 0x00 encodes as "A…", one starting 0xd0 as "2…": text order puts "2…" first.
    const k1 = new Uint8Array(32).fill(1)
    k1[0] = 0
    const k2 = new Uint8Array(32).fill(2)
    k2[0] = 0xd0
    const [a1, a2] = [address(k1), address(k2)]
    expect(a2 < a1).toBe(true)
    const gate = Number(env.gate)
    const scope = nativeScope(gate, [k2, k1])
    const grant = (owner: Uint8Array, id: number) => {
      const rec = concat([owner, publicKey(env.delegate as string), scope, itob(5000), Uint8Array.of(1)])
      return [new Uint8Array(32).fill(id), rec] as const
    }
    const grants = [grant(k1, 7), grant(k2, 9)]
    const registry = Number(env.registry)
    const src: Source = {
      round: async () => 40,
      time: async () => 0,
      app: async (id) => (state.apps[String(id)] as Dump['apps'][string]).app.params,
      box: async (id, name) =>
        id === registry ? (grants.find(([g]) => hex(g) === hex(name))?.[1] ?? null) : box(String(id), name),
      boxNames: async (id) =>
        id === registry ? grants.map(([g]) => g) : Object.keys(state.apps[String(id)]?.boxes ?? {}).map(b64),
      stake: async () => 0n,
      onlineStake: async () => 0n,
    }
    const chain = await readChain(src, gate)
    const [node] = await findNodes(src, chain, a2)
    if (!node) throw new Error('no node')
    expect(node.scopeOk).toBe(true)
    expect(node.members.map(address)).toEqual([a1, a2])
    expect(node.accounts).toEqual([a2, a1])
    expect(node.grants.map((g) => g?.owner)).toEqual([a1, a2])
    const release = chain.releases[0] as NonNullable<(typeof chain.releases)[0]>
    const input = bookingInput(chain, node, { release, expiry: 100, requested: 0n }, 1000)
    // Format 4 and later: permit (201 + 32·2), 56-byte receipt and one prepaid marker per account,
    // 5000 + 400·(2·33 + 226 + 96) + 2·22,100.
    expect(input.deposit).toBe(5000 + 400 * (2 * 33 + 226 + 96) + 2 * 22_100)
    const sp = {
      flatFee: true,
      fee: 0n,
      minFee: 1000n,
      firstValid: 40n,
      lastValid: 1040n,
      genesisID: 'x',
      genesisHash: new Uint8Array(32),
    }
    const call = bookingGroup(input, sp)[1] as algosdk.Transaction
    const args = call.applicationCall?.appArgs ?? []
    expect(hex(args[5] as Uint8Array)).toBe(`0040${hex(k1)}${hex(k2)}`)
    expect(hex(args[6] as Uint8Array)).toBe(`0040${hex(new Uint8Array(32).fill(7))}${hex(new Uint8Array(32).fill(9))}`)
    expect(call.applicationCall?.access.filter((r) => r.address).map((r) => r.address?.toString())).toEqual([a2, a1])
  },
)

test('a signed file keeps signature kinds algosdk does not model (Falcon pqsig) byte for byte', () => {
  const sp = {
    flatFee: true,
    fee: 0n,
    minFee: 1000n,
    firstValid: 1n,
    lastValid: 10n,
    genesisID: 'x',
    genesisHash: new Uint8Array(32),
  }
  const t = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: env.delegate as string,
    receiver: env.owner as string,
    amount: 1n,
    suggestedParams: sp,
  })
  const unsigned = decode(exportUnsigned([t]), { useMap: true }) as Map<string, unknown>
  const signed = new Map([['pqsig', new Map([['s', new Uint8Array(40)]])], ...unsigned])
  const file = encode(signed, { sortKeys: true })
  expect(splitFile(file)).toEqual([file])
  expect(importSigned(file, [t])).toEqual([file])
  expect(() => importSigned(exportUnsigned([t]), [t])).toThrow('not signed')
})

// New contract (NUP_DEV_RELEASE: src/generated staged from a governor-votes snapshot): bookings read the H box of
// each approved release and refuse while another seat's hold runs.
test.skipIf(!process.env.NUP_DEV_RELEASE)(
  'new contract: a running hold on an approved release refuses booking',
  async () => {
    const gate = Number(env.gate)
    const target = b64(Buffer.from(env.target as string, 'hex').toString('base64'))
    const held = concat([publicKey(env.delegate as string), itob(10_000)])
    const src: Source = {
      round: async () => 40,
      time: async () => 0,
      app: async (id) => (state.apps[String(id)] as Dump['apps'][string]).app.params,
      box: async (id, name) => (hex(name) === hex(concat([utf8('H'), target])) ? held : box(String(id), name)),
      boxNames: async (id) => Object.keys(state.apps[String(id)]?.boxes ?? {}).map(b64),
      stake: async () => 0n,
      onlineStake: async () => 0n,
    }
    const chain = await readChain(src, gate)
    expect(chain.gate.holds).toBe(true)
    expect(chain.releases[0]?.heldBy).toEqual([{ holder: env.delegate as string, until: 10_000n }])
    const [node] = await findNodes(src, chain, env.owner as string)
    const current = { ...chain, gate: { ...chain.gate, program: { kind: 'current' as const, hash: '' } } }
    expect(() =>
      bookingInput(
        current,
        node as NonNullable<typeof node>,
        { release: chain.releases[0] as never, expiry: 800, requested: 0n },
        1000,
      ),
    ).toThrow('on hold')
    // Gates with proposals (lib/ledger.sh check_proposal): the node installs only a digest the proposal lists.
    const proposing = { ...current, gate: { ...current.gate, proposals: true } }
    const free = { ...(chain.releases[0] as NonNullable<(typeof chain.releases)[0]>), heldBy: [] }
    const book = (proposal: typeof free.proposal) =>
      bookingInput(
        proposing,
        node as NonNullable<typeof node>,
        { release: { ...free, proposal }, expiry: 800, requested: 0n },
        1000,
      )
    expect(() => book(null)).toThrow('release proposal mismatch: the manifest has no release proposal')
    expect(() =>
      book({ manifest: free.manifest, flags: 0, version: '5.3.0', digests: [new Uint8Array(32)], masks: [1n] }),
    ).toThrow('does not list this digest')
    expect(
      hex(book({ manifest: free.manifest, flags: 0, version: '5.3.0', digests: [free.target], masks: [1n] }).target),
    ).toBe(hex(free.target))
  },
)

test('a booking under 30,000 ALGO reserves nothing; it is not 100% of the stake', () => {
  expect(weightText(1_000_000n)).toBe('under 30,000 ALGO online, no stake reserved')
  expect(weightText(1_010_000n)).toBe('small-validator start')
  expect(weightText(5_000n)).toBe('0.50% of online stake reserved')
})
