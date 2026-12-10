// Governance actions on the release's program: ballots and box references as the CLI builds them, and (NUP_LIVE=1)
// seat calls simulated on the live testnet gate 781261064 with empty signatures, plus a refused non-seat.
import { expect, test } from 'bun:test'
import { concat, hex, utf8 } from '../src/chain'
import { hasMethod, holdKey, releaseKey } from '../src/contract'
import { build, releaseBallot, tally } from '../src/gov/build'
import { parseDigest, rolesOf } from '../src/gov/roles'
import { appAddress, simulate } from '../src/tx'

const live = process.env.NUP_LIVE === '1'
const seats = [
  'COOP4HTKFJZCEZBDXCTCQBVIGOQXLBPNMBASVT3MYUCSDRZVYRVHFR6P2E',
  'AQ2WH4DQDAZBRHXBCSLLWJ6E6B2PEP3QKDPT3ZWKOWMWBVX7N5BEVB3FIM',
  'D6IGPQYOQQP2BVKNTZUPLUIH7KW2ZT6A6LJKCNTGIUC6TCDIFWAJR3ZP3E',
]
const target = new Uint8Array(32).fill(0xab)
const manifest = new Uint8Array(32).fill(0xcd)

test('release ballot is sha256(36bf935f ‖ itob(seq) ‖ target ‖ manifest), as OPERATIONS.md computes it', async () => {
  const cli = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      concat([
        Uint8Array.from([0x36, 0xbf, 0x93, 0x5f]),
        Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 7]),
        target,
        manifest,
      ]) as BufferSource,
    ),
  )
  expect(hex(releaseBallot(7n, target, manifest))).toBe(hex(cli))
})

test('tally: approvals must exceed seats/2 plus rejects; rejects count from 5 seats', () => {
  const b = releaseBallot(1n, target, manifest)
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

test.skipIf(!live)('testnet: approveRelease from a seat simulates and references t<target> like the CLI', async () => {
  const r = await build({ method: 'approveRelease', args: [target, manifest] }, seats[0] as string)
  const call = r.txns.at(-1)
  const names = call?.applicationCall?.boxes.map((b) => hex(b.name)) ?? []
  expect(names[0]).toBe(hex(releaseKey(target)))
  if (hasMethod('hold')) expect(names[1]).toBe(hex(holdKey(target)))
  expect(call?.fee).toBe(20_000n)
  const s = await simulate(r.txns)
  expect(s.failure).toBeUndefined()
  expect(s.events.map((e) => e.name)).toContain('Vote')
})

test.skipIf(!live)('testnet: withdrawVote and pause from seat 0 (also the guardian) simulate', async () => {
  for (const m of ['withdrawVote', 'pause']) {
    const s = await simulate((await build({ method: m, args: [] }, seats[0] as string)).txns)
    expect(s.failure).toBeUndefined()
  }
})

test.skipIf(!live)('testnet: a non-seat is refused with the contract message', async () => {
  for (const m of ['withdrawVote', 'pause']) {
    const s = await simulate((await build({ method: m, args: [] }, appAddress())).txns)
    expect(s.failure).toContain('not a current admin')
  }
  const s = await simulate((await build({ method: 'approveRelease', args: [target, manifest] }, appAddress())).txns)
  expect(s.failure).toContain('not a current admin')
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
  expect(autoActions.includes('Propose a release')).toBe(hasMethod('proposeRelease'))
  expect(autoActions).not.toContain('Your vote')
  expect(as('A7NMWS3NT3IUDMLVO26ULGXGIIOUQ3ND2TXSER6EBGRZNOBOUIQXHIBGDE')).toContain('holds no seat')
  const seat = renderToStaticMarkup(
    createElement(Actions, { ...props, address: seats[1] as string, roles: rolesOf(gate, seats[1] as string) }),
  )
  for (const label of ['Your vote', 'Approve', 'Withdraw my vote', 'Other matters', 'Pause installations now'])
    expect(seat).toContain(label)
  expect(seat.includes('Propose a release')).toBe(hasMethod('proposeRelease'))
  if (hasMethod('hold')) for (const label of ['Reject', 'Hold', 'Abstain', 'Check in']) expect(seat).toContain(label)
})

function algosdkKey(a: string): Uint8Array {
  return (require('algosdk') as typeof import('algosdk')).decodeAddress(a).publicKey
}
