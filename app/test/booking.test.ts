// The operator's ask for the Validator panel: "approve/schedule upgrade, cancel". Here: the booking group the SPA
// builds from chain state is byte-identical to what `updater.sh booking-request` (NodeUp 0.5.6) wrote for the same
// node, release, expiry and window. The fixtures were captured on a private dev-mode ledger running the release's
// gate, delegation registry and Réti test registry (tests/delegation-registry.sh with TEST_UNSIGNED_BOOKING=1): the
// CLI's unsigned file next to every app and box it read. goal adds a random 8-byte note to each transaction; the
// test passes the CLI's notes in, so every other byte (fields, fee, references, access-list order, group ID) must
// match.
import { expect, test } from 'bun:test'
import algosdk from 'algosdk'
import { b64 } from '../src/chain'
import { exportUnsigned, splitFile } from '../src/tx'
import { bookingGroup, bookingInput, cancelGroup, cancelInput, Refusal } from '../src/validator/build'
import { type Chain, findNodes, readChain } from '../src/validator/find'
import { decodePermit, permitDeposit } from '../src/validator/layout'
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
  const input = bookingInput(chain, node, { release, expiry: 800, requested }, f.minFee)
  const notes = f.notes.length === 2 ? f.notes : [new Uint8Array(), f.notes[0] as Uint8Array]
  return { f, chain, node, input, file: exportUnsigned(bookingGroup(input, f.sp, notes)) }
}

test('native first booking matches the CLI file byte for byte (deposit, bookNative, access list)', async () => {
  const { f, node, input, file } = await build('native', env.owner as string, 0n)
  expect(node.scopeOk).toBe(true)
  expect(input.deposit).toBe(permitDeposit('native', 1))
  expect(input.deposit).toBe(108_500)
  expect(Buffer.from(file).toString('hex')).toBe(Buffer.from(f.cli).toString('hex'))
})

test('priority replacement reuses the permit (no deposit) and matches the CLI file', async () => {
  const { f, input, file } = await build('renewal', env.delegate as string, 1n)
  expect(input.deposit).toBe(0)
  expect(Buffer.from(file).toString('hex')).toBe(Buffer.from(f.cli).toString('hex'))
})

test('Réti first booking matches the CLI file (124,500 deposit, bookReti, registry resources)', async () => {
  const { f, node, input, file } = await build('reti', '1', 0n)
  expect(node.reti?.node).toBe(1)
  expect(node.reti?.owner).toBe(env.owner as string)
  expect(input.deposit).toBe(124_500)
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
  // The fixture was captured before the Réti booking confirmed: give the node the permit it then held.
  const found = (await findNodes(f.src, chain, '1'))[0]
  if (!found?.reti) throw new Error('Réti node missing')
  const bytes = new Uint8Array(288)
  bytes.set(found.reti.slots, 168)
  bytes.set(found.grants[0]?.id as Uint8Array, 256)
  const reti = { ...found, permit: decodePermit(bytes, true) }
  const owner = cancelGroup(cancelInput(chain, reti, env.owner as string, 1000), f.sp)[0] as algosdk.Transaction
  expect(owner.applicationCall?.appArgs[0]).toEqual(
    algosdk.ABIMethod.fromSignature('cancelReti(uint64,uint64,byte[24],byte[32])void').getSelector(),
  )
  expect(() => cancelInput(chain, reti, 'SOMEONE-ELSE', 1000)).toThrow()
  expect(owner.fee).toBe(2000n)
  const byDelegate = cancelGroup(cancelInput(chain, reti, '' + reti.permit?.delegate, 1000), f.sp)[0]
  expect(byDelegate?.fee).toBe(4000n)
})

test('ARC-28 event selectors hash the bare signature (GateOpened = 0x157fb99b, as the gate TEAL emits)', async () => {
  const { decodeEvent } = await import('../src/tx')
  const log = new Uint8Array(84)
  log.set([0x15, 0x7f, 0xb9, 0x9b])
  expect(decodeEvent(log)?.name).toBe('GateOpened')
})
