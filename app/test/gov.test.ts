// Governance actions on the release's program: ballots and box references as the CLI builds them, and (NUP_LIVE=1)
// seat calls simulated on the live mainnet gate 3814814814 (NodeUp 0.5.14, format 5) with empty signatures, plus a refused
// non-seat. Simulation only: nothing is signed or sent.
import { expect, test } from 'bun:test'
import { concat, hex, utf8 } from '../src/chain'
import { hasMethod, holdKey, proposalKey, releaseKey } from '../src/contract'
import { build, releaseBallot, tally } from '../src/gov/build'
import { bundleAction, bundleFlags, localManifest } from '../src/gov/bundle'
import { parseDigest, rolesOf } from '../src/gov/roles'
import { appAddress, method, simulate } from '../src/tx'

const live = process.env.NUP_LIVE === '1'
// Mainnet gate 3814814814: its five seats and the guardian (not a seat).
const seats = [
  'HEHACPBR64ZWDSQ2WJKJEVNHOLRGDPNUZPZ5KXJRGGL7C4OVDIYJ7MLSJ4',
  '2ZIW5AAQLU33QXLJZYRMMFPQPWBYGASPOWKDDW7REOZYTYKUQWGG4IPHCU',
  'J2AH2HV6WLVKJ4QNRSI3YNFCXV24TPXKXDK5XDEFHMVZ2BVL5BRGJ36KDU',
  'WEE5J5EVEY57XSXSNM4757VCHDLDIT2Y2KG3YUMCXJ5K6OORDWXR735IJY',
  'QOT67FBO3RWRMKUDPSLPSLMKMW3NTW2FMKZGKJJKM6ZH3O47S3EDERMZLU',
]
const guardianAddr = 'SGF56YJMNS27CXOK5F6WGMPSWCHCVHFD7C423FTXKE6UBXSPTRAJZQFNN4'
/**
 * A seat or guardian with no ALGO cannot pay the fee: simulation stops at `overspend` before the gate runs. Until the
 * mainnet seats are funded the live tests check that, and say so; the gate's own checks run once they are.
 */
async function unfunded(address: string, failure: string | undefined): Promise<boolean> {
  const { algod } = await import('../src/tx')
  if ((await algod.accountInformation(address).exclude('all').do()).amount > 0n) return false
  expect(failure).toContain('overspend')
  console.log(`${address} holds no ALGO: simulation stops at the fee, the gate's checks are not reached`)
  return true
}
const target = new Uint8Array(32).fill(0xab)
const manifest = new Uint8Array(32).fill(0xcd)

test('release ballot is sha256(selector ‖ itob(seq) ‖ target ‖ manifest ‖ flags), the payload approveRelease hashes', async () => {
  const selector = method('approveRelease')?.getSelector() as Uint8Array
  expect(method('approveRelease')?.getSignature()).toBe('approveRelease(uint64,byte[32],byte[32],uint8)void')
  const cli = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      concat([selector, Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 7]), target, manifest, Uint8Array.of(3)]) as BufferSource,
    ),
  )
  expect(hex(releaseBallot(7n, target, manifest, 3))).toBe(hex(cli))
  // Votes for the same binary with other flags do not add up.
  expect(hex(releaseBallot(7n, target, manifest, 1))).not.toBe(hex(cli))
})

test('tally: approvals must exceed seats/2 plus rejects; rejects count from 5 seats; flags split the ballots', () => {
  const b = releaseBallot(1n, target, manifest, 0)
  const other = releaseBallot(1n, target, manifest, 1)
  expect(tally([b, b, other, other, null], b, true)).toMatchObject({ approvals: 2, needed: 3, passes: false })
  const r = concat([utf8('-'), b])
  expect(tally([b, b, null, null, null], b, true)).toMatchObject({ approvals: 2, rejects: 0, needed: 3, passes: false })
  expect(tally([b, b, r, null, null], b, true)).toMatchObject({ rejects: 1, needed: 4 })
  expect(tally([b, r, null], b, true)).toMatchObject({ rejects: 0, needed: 2, passes: false })
  expect(tally([b, b, r], b, true).passes).toBe(true)
})

test('digests parse as hex or base64', () => {
  expect(parseDigest('ab'.repeat(32))).toEqual(target)
  expect(parseDigest(`b64:${Buffer.from(target).toString('base64')}`)).toEqual(target)
  expect(parseDigest('abcd')).toBeNull()
})

test('roles from gate state', () => {
  const gate = { seats, autoAttesters: [seats[2] as string], named: {} } as unknown as Parameters<typeof rolesOf>[0]
  expect(rolesOf(gate, seats[1] as string)).toEqual({ seat: 1, guardian: false, auto: false })
  expect(rolesOf(gate, seats[2] as string)).toMatchObject({ seat: 2, auto: true })
  expect(rolesOf(gate, appAddress())).toEqual({ seat: null, guardian: false, auto: false })
})

// Gate 3814814814 has no bundle yet: approveRelease references t, H and p‖manifest‖flags like the CLI and is refused
// before signing and by the gate; a seat's bundle (built by the form's code from a local manifest) simulates.
test.skipIf(!live)('mainnet: approveRelease from a seat references t, H, p‖m‖f; a seat bundle simulates', async () => {
  const r = await build({ method: 'approveRelease', args: [target, manifest, 0] }, seats[0] as string)
  const call = r.txns.at(-1)
  const names = call?.applicationCall?.boxes.map((b) => hex(b.name)) ?? []
  // Plus the spare read-budget reference every governance call carries (a format 5 gate needs it).
  expect(names).toEqual([
    ...[releaseKey(target), holdKey(target), proposalKey(manifest, 0)].map(hex),
    hex(utf8('install.sh')),
  ])
  expect(call?.fee).toBe(20_000n)
  expect(r.refusal).toContain('release not proposed')
  const refused = (await simulate(r.txns)).failure
  if (await unfunded(seats[0] as string, refused)) return
  expect(refused).toContain('release not proposed')
  const bytes = utf8(
    JSON.stringify({
      schema: 1,
      artifacts: { 'linux-amd64-deb': { version: '9.9.9', channel: 'stable', algod_sha256: hex(target) } },
    }),
  )
  const m = await localManifest(bytes)
  const flags = bundleFlags({ critical: true, consensus: true, binaryOnly: false })
  const propose = await build(bundleAction(m, flags), seats[0] as string)
  expect(propose.refusal).toBeUndefined()
  expect(propose.txns[0]?.payment?.amount).toBe(41_700n)
  const sim = await simulate(propose.txns)
  expect(sim.failure).toBeUndefined()
  expect(sim.events.find((e) => e.name === 'ReleaseProposed')?.args.field8).toBe(3n)
})

test.skipIf(!live)('mainnet: withdrawVote from seat 0 and pause from the guardian simulate', async () => {
  for (const [m, who] of [
    ['withdrawVote', seats[0]],
    ['pause', guardianAddr],
  ] as const) {
    const s = await simulate((await build({ method: m, args: [] }, who as string)).txns)
    if (await unfunded(who as string, s.failure)) continue
    expect(s.failure).toBeUndefined()
  }
})

// The non-seat here is the gate's own funded account: its calls reach the program, which also shows that the
// governance group's spare box reference covers a format 5 gate's read budget on mainnet.
test.skipIf(!live)('mainnet: a non-seat is refused with the contract message', async () => {
  for (const m of ['withdrawVote', 'pause']) {
    const s = await simulate((await build({ method: m, args: [] }, appAddress())).txns)
    expect(s.failure).toContain('not a current admin')
  }
  // approveRelease checks the bundle before the seat; a non-seat may not propose a bundle either.
  const bytes = utf8(
    JSON.stringify({ schema: 1, artifacts: { 'linux-amd64-deb': { version: '9.9.9', algod_sha256: hex(target) } } }),
  )
  const p = await build(bundleAction(await localManifest(bytes), 5), appAddress())
  expect(p.refusal).toBe('binary-only needs a critical flag and an admin seat')
  // Neither a seat nor an automated attester: the gate refuses the proposer first.
  expect((await simulate(p.txns)).failure).toContain('not a current admin')
})

test('the panel offers an automated attester the Attest view (and Propose), a seat its votes, anyone else a hint', async () => {
  // The Propose form reads #/gov?manifest= from the location.
  ;(globalThis as { location?: { hash: string } }).location ??= { hash: '' }
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  const { GovPanel } = await import('../src/gov/GovActions')
  const { default: Actions } = await import('../src/gov/Actions')
  const gate = {
    seats,
    autoAttesters: [appAddress()],
    ballots: [null, null, null],
    holds: new Map(),
    seen: [0n, 0n, 0n],
    named: { guardian: algosdkKey(seats[0] as string), sequence: 4n, cycle: 0n, holdRounds: 30_900n },
    upgrades: [null, null, null],
    raw: new Map(),
  } as unknown as Parameters<typeof rolesOf>[0]
  const props = { gate, program: { kind: 'current', hash: '' } as const, round: 100, releases: [] }
  const as = (address: string | null) => renderToStaticMarkup(createElement(GovPanel, { ...props, address }))
  const auto = as(appAddress())
  expect(auto).toContain('automated attester')
  expect(auto).not.toContain('Approve')
  expect(auto).not.toContain('Pause')
  // Gates with proposals: the attester also gets the action panel, lazily, for Propose only.
  expect(auto.includes('Loading the actions')).toBe(hasMethod('proposeRelease'))
  const autoActions = renderToStaticMarkup(
    createElement(Actions, { ...props, address: appAddress(), roles: rolesOf(gate, appAddress()) }),
  )
  expect(autoActions.includes('Create a release bundle')).toBe(hasMethod('proposeRelease'))
  expect(autoActions).not.toContain('Your vote')
  expect(as('A7NMWS3NT3IUDMLVO26ULGXGIIOUQ3ND2TXSER6EBGRZNOBOUIQXHIBGDE')).toContain('holds no seat')
  const seat = renderToStaticMarkup(
    createElement(Actions, { ...props, address: seats[1] as string, roles: rolesOf(gate, seats[1] as string) }),
  )
  for (const label of ['Your vote', 'Approve', 'Withdraw my vote', 'Other matters', 'Pause installations now'])
    expect(seat).toContain(label)
  expect(seat.includes('Create a release bundle')).toBe(hasMethod('proposeRelease'))
  expect(seat).toContain('Local manifest file')
  if (hasMethod('hold')) for (const label of ['Reject', 'Hold', 'Abstain', 'Check in']) expect(seat).toContain(label)
})

function algosdkKey(a: string): Uint8Array {
  return (require('algosdk') as typeof import('algosdk')).decodeAddress(a).publicKey
}
