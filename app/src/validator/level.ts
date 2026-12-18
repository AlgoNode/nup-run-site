// Validator opt-in and per-digest decline, built locally from the pinned gate and current grants.
// Same group, access list and deposits as NodeUp 0.5.14 lib/booking-request.sh build_level_request (format 5 gate): the
// calendar markers after the calendar box (or in a resources() call for four or five accounts), prepaid with the permit
// and its 56-byte receipt.
import algosdk from 'algosdk'
import { concat, equal, fromHex } from '../chain'
import { calendarKey } from '../contract'
import platforms from '../generated/platform-index.json'
import { call } from '../tx'
import { assemble, programCheck, Refusal, splitMarkers } from './build'
import { type Chain, live, type Node } from './find'
import { levelKey, markerKeys, permitDeposit, receiptKey, retiValidatorKey } from './layout'

export const platformOptions = Object.entries(platforms)
export type LevelChoice = { level: number; platform: number } | { decline: string }

/** `notes` replaces the random notes in group order (test vectors compare against a CLI file). */
export function levelGroup(
  chain: Chain,
  node: Node,
  choice: LevelChoice,
  sp: algosdk.SuggestedParams,
  notes?: Uint8Array[],
) {
  programCheck(chain)
  const { gate } = chain
  if (!gate.tiers) throw new Refusal('this gate does not support automatic upgrades')
  const { delegate, level: previous, reti, permit } = node
  if (!node.scopeOk || !delegate || !node.grants.length) throw new Refusal('no delegate with this exact scope')
  const grants = node.grants.map((g) => {
    if (!g || !live(g, gate.round) || g.delegate !== delegate || !equal(node.scope, g.scope))
      throw new Refusal('renew the delegation grants for this node first')
    return g.id
  })

  let level: number
  let platform: number
  let declined: Uint8Array
  if ('decline' in choice) {
    if (!previous) throw new Refusal('set a level before declining a release')
    if (!/^[0-9a-f]{64}$/i.test(choice.decline)) throw new Refusal('enter the full 64-digit algod SHA-256')
    declined = fromHex(choice.decline)
    level = previous.level
    platform = previous.platform
  } else {
    ;({ level, platform } = choice)
    declined = previous?.declined ?? new Uint8Array(32)
  }
  if (!Number.isInteger(level) || level < 0 || level > 3) throw new Refusal('invalid level')
  const platformName = platformOptions.find(([, bit]) => bit === platform)?.[0]
  if (!platformName) throw new Refusal('choose the platform of the validator host')
  const fee = Number(sp.minFee)
  if (fee !== 1000) throw new Refusal('unexpected network fee, check the node')
  const removing = level === 0 && !declined.some(Boolean)
  const key = levelKey(node.key)
  const rent = previous || removing ? 0 : 2500 + 400 * (key.length + 99 + 32 * grants.length)
  const booking = node.receipt || removing ? 0 : permitDeposit(node.kind, node.members.length)
  const deposit = rent + booking
  const to = algosdk.getApplicationAddress(gate.id).toString()
  const cancel = permit?.kind === 3 && (level === 0 || level < (previous?.level ?? 0) || equal(permit.target, declined))
  const { inline, extra } = splitMarkers(markerKeys(node.kind, node.key, node.members))
  const app = (note: Uint8Array) =>
    call(
      {
        method: 'setLevel',
        args: [
          reti?.validator ?? 0n,
          BigInt(reti?.node ?? 0),
          reti?.slots ?? new Uint8Array(24),
          reti ? new Uint8Array() : concat(node.members),
          concat(grants),
          level,
          platform,
          declined,
        ],
        sender: delegate,
        appId: gate.id,
        accounts: node.accounts,
        apps: reti ? [gate.delegation, gate.reti] : [gate.delegation],
        foreignBoxes: [
          ...grants.map((name) => ({ appId: gate.delegation, name })),
          ...(reti ? [{ appId: gate.reti, name: retiValidatorKey(reti.validator) }] : []),
          ...[node.key, receiptKey(node.key), calendarKey, ...inline, key].map((name) => ({ appId: gate.id, name })),
        ],
        fee: 20 * fee,
        access: true,
        note,
      },
      { ...sp, genesisID: '' },
    )
  const txns = assemble({ sender: delegate, gate: gate.id, extra, deposit, minFee: fee }, app, sp, notes)
  return { txns, delegate, grants, deposit, to, level, platform, platformName, declined, removing, cancel }
}
