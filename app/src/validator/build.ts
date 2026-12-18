// Booking and cancellation groups. The booking group is the one `updater.sh booking-request` writes
// (lib/booking-request.sh, NodeUp 0.5.14): for a native node of four or five accounts a resources() call carrying its
// marker boxes, an optional permit deposit from B to the gate, then bookNative or bookReti with a flat fee of 257
// minimum fees and the same references, written as one access list in the same order. Like goal, each transaction
// carries a random 8-byte note and the application calls omit the genesis ID. On a release-tiers gate the call also
// takes the booking mode (0 normal, 1 early, 2 binary-only with acknowledgement), which the gate stores as the
// permit's kind byte. Format 3 adds the calendar markers (m ‖ account, m ‖ Réti key) after the calendar box and
// prepays them with the permit deposit. Format 4 keeps the group and grows the receipt to 56 bytes (payer and box
// rent, returned on cancel: deposits rise by 16,000) and refuses a manual booking that may expire before its window
// ends. A format 5 gate (above 8,192 bytes) needs box read budget for its excess; the booking's own box references
// cover it, as the CLI's do.
// Loaded lazily with the actions: this module pulls in algosdk through tx.ts.
import algosdk from 'algosdk'
import { concat, equal } from '../chain'
import { BINARY_ONLY, calendarBytes, calendarKey, earlyKey, releaseKey } from '../contract'
import { call, group, payment } from '../tx'
import type { Chain, Node, Release } from './find'
import { live } from './find'
import {
  bookingFeeFactor,
  inlineMarkers,
  levelKey,
  markerKeys,
  type Permit,
  permitDeposit,
  receiptKey,
  retiValidatorKey,
  smallMarker,
} from './layout'

export interface BookingInput {
  kind: 'native' | 'reti'
  gate: number
  delegation: number
  reti: number
  delegate: string
  target: Uint8Array
  approvalId: Uint8Array
  consent: Uint8Array
  expiry: number
  /** 0 earliest ordinary start, 1 priority (small validators, current hour), or a UNIX UTC hour boundary. */
  requested: bigint
  /** Sorted raw member keys (native) and their addresses in account-reference order. */
  members: Uint8Array[]
  accounts: string[]
  /** Native: one grant per member in member order. Réti: the owner's grant. */
  grants: Uint8Array[]
  key: Uint8Array
  reti_?: { validator: bigint; node: number; slots: Uint8Array }
  /** Permit storage deposit (0 when the permit exists and is reused). */
  deposit: number
  minFee: number
  /** Release tiers: the booking mode; null on a gate before release tiers (no mode argument). */
  mode: BookingMode | null
  /** Format 3 marker boxes, members sorted (empty before release tiers). */
  markers: Uint8Array[]
}

/** 0 normal, 1 early (no majority approval, open by automated vouches), 2 binary-only with acknowledgement. */
export type BookingMode = 0 | 1 | 2

const randomNote = (): Uint8Array => crypto.getRandomValues(new Uint8Array(8))

/** Markers in the call itself (Réti, or up to three native accounts) and those a resources() call carries. */
export function splitMarkers(markers: Uint8Array[]): { inline: Uint8Array[]; extra: Uint8Array[] } {
  return markers.length <= inlineMarkers ? { inline: markers, extra: [] } : { inline: [], extra: markers }
}

/**
 * lib/booking-request.sh write_unsigned_group: [resources() with the extra markers +] [deposit payment +] the call,
 * grouped when there is more than one. `notes` are the transactions' notes in group order (random by default).
 */
export function assemble(
  p: { sender: string; gate: number; extra: Uint8Array[]; deposit: number; minFee: number },
  app: (note: Uint8Array) => algosdk.Transaction,
  sp: algosdk.SuggestedParams,
  notes?: Uint8Array[],
): algosdk.Transaction[] {
  const n = [...(notes ?? [])]
  const next = () => n.shift() ?? randomNote()
  const txns: algosdk.Transaction[] = []
  if (p.extra.length)
    txns.push(
      call(
        {
          method: 'resources',
          args: [],
          sender: p.sender,
          boxes: p.extra,
          fee: p.minFee,
          note: next(),
          access: true,
          appId: p.gate,
        },
        { ...sp, genesisID: '' },
      ),
    )
  if (p.deposit)
    txns.push(payment(p.sender, algosdk.getApplicationAddress(p.gate).toString(), p.deposit, sp, p.minFee, next()))
  txns.push(app(next()))
  return group(txns)
}

/** `notes` replaces the random notes in group order (test vectors compare against a CLI file). */
export function bookingGroup(
  i: BookingInput,
  sp: algosdk.SuggestedParams,
  notes?: Uint8Array[],
): algosdk.Transaction[] {
  const { inline, extra } = splitMarkers(i.markers)
  const release = [i.target, i.approvalId, i.consent, BigInt(i.expiry)]
  const mode = i.mode === null ? [] : [i.mode]
  // The CLI's order: before release tiers the release box first; with them the permit, receipt, calendar, the early
  // record of an early booking, then the release box.
  const names =
    i.mode === null
      ? [releaseKey(i.target), i.key, receiptKey(i.key), calendarKey]
      : [
          i.key,
          receiptKey(i.key),
          calendarKey,
          ...inline,
          ...(i.mode === 1 ? [earlyKey(i.target)] : []),
          releaseKey(i.target),
        ]
  const own = names.map((name) => ({ appId: i.gate, name }))
  const grantBoxes = i.grants.map((name) => ({ appId: i.delegation, name }))
  const app = (note: Uint8Array) =>
    i.reti_
      ? call(
          {
            method: 'bookReti',
            args: [
              ...release,
              i.reti_.validator,
              BigInt(i.reti_.node),
              i.reti_.slots,
              i.grants[0] as Uint8Array,
              i.requested,
              ...mode,
            ],
            sender: i.delegate,
            accounts: i.accounts,
            apps: [i.delegation, i.reti],
            foreignBoxes: [...grantBoxes, { appId: i.reti, name: retiValidatorKey(i.reti_.validator) }, ...own],
            fee: bookingFeeFactor * i.minFee,
            note,
            access: true,
            appId: i.gate,
          },
          { ...sp, genesisID: '' },
        )
      : call(
          {
            method: 'bookNative',
            args: [...release, concat(i.members), concat(i.grants), i.requested, ...mode],
            sender: i.delegate,
            accounts: i.accounts,
            apps: [i.delegation],
            foreignBoxes: [...grantBoxes, ...own],
            fee: bookingFeeFactor * i.minFee,
            note,
            access: true,
            appId: i.gate,
          },
          { ...sp, genesisID: '' },
        )
  return assemble({ sender: i.delegate, gate: i.gate, extra, deposit: i.deposit, minFee: i.minFee }, app, sp, notes)
}

export class Refusal extends Error {}

export interface BookingChoice {
  release: Release
  expiry: number
  requested: bigint
  /** Release tiers: 2 only with the delegate's acknowledgement of a binary-only release; early follows the release. */
  acknowledged?: boolean
}

/** The mode a release needs: early when not approved, 2 for an approved binary-only release, otherwise 0. */
export function bookingMode(r: Release): BookingMode {
  if (r.early) return 1
  return r.flags !== null && r.flags & BINARY_ONLY ? 2 : 0
}

/** Checks what the CLI and the gate check before a booking, and returns the group's inputs. */
export function bookingInput(chain: Chain, node: Node, c: BookingChoice, minFee: number): BookingInput {
  const { gate } = chain
  const refuse = (m: string): never => {
    throw new Refusal(m)
  }
  programCheck(chain)
  if (gate.cycle % 2n === 1n) refuse('the gate is paused: no bookings until governance resumes it')
  const mode = gate.tiers ? bookingMode(c.release) : null
  if (mode === 1) {
    if (c.release.early?.kind !== 'open') refuse('release not open early')
  } else if (!chain.releases.some((r) => !r.early && r.approvalId.every((b, k) => b === c.release.approvalId[k])))
    refuse('this release is not approved on the gate')
  if (mode === 2 && !c.acknowledged)
    refuse('binary-only release needs acknowledgement: the source code is not public yet, nobody can rebuild it')
  if (c.release.heldBy.length)
    refuse(
      `this release is on hold by ${c.release.heldBy.map((h) => h.holder).join(', ')} until round ${c.release.heldBy[0]?.until}`,
    )
  // lib/ledger.sh check_proposal: the node installs only a digest the manifest's proposal lists.
  if (gate.proposals && !c.release.proposal?.digests.some((d) => equal(d, c.release.target)))
    refuse(
      `release proposal mismatch: ${c.release.proposal ? "the manifest's release proposal does not list this digest" : 'the manifest has no release proposal'}, so the node would refuse to install it`,
    )
  if (!(c.expiry > gate.round && c.expiry <= gate.round + 60_000))
    refuse(`expiry must lie after round ${gate.round} and at most 60,000 rounds ahead`)
  // Format 4 (lib/booking-request.sh): the gate refuses a manual booking whose expiry comes before its window ends,
  // counting a round as 2 seconds. A requested hour ends by the next UTC hour; the earliest window is chosen on-chain.
  if (c.requested >= 3600n) {
    const minimum = gate.round + Math.floor((Number(c.requested) + 3600 - gate.time + 1) / 2)
    if (c.expiry < minimum) refuse(`booking expiry ends before the requested window; use at least round ${minimum}`)
  }
  if (!node.scopeOk)
    refuse('the grants do not bind this exact member set (scope mismatch); every member needs a fresh grant')
  if (!node.delegate) refuse('no delegate B: the node has no grant for this gate')
  node.grants.forEach((g, k) => {
    if (!g) refuse(`member ${node.accounts[k] ?? k} has no grant to ${node.delegate}`)
    else if (!live(g, gate.round)) refuse(`grant ${algosdk.encodeAddress(g.id)} is revoked or expired`)
    else if (BigInt(c.expiry) > g.expiry)
      refuse(`booking would outlive grant ${algosdk.encodeAddress(g.id)} (expires round ${g.expiry})`)
  })
  // Release tiers charge the permit and its receipt while the receipt is absent; before, the permit while absent.
  const reuse = gate.tiers ? node.receipt !== null : node.permit !== null
  return {
    kind: node.kind,
    gate: gate.id,
    delegation: gate.delegation,
    reti: gate.reti,
    delegate: node.delegate as string,
    target: c.release.target,
    approvalId: c.release.approvalId,
    consent: gate.consent,
    expiry: c.expiry,
    requested: c.requested,
    members: node.members,
    accounts: node.accounts,
    grants: node.grants.map((g) => (g as NonNullable<typeof g>).id),
    key: node.key,
    reti_: node.reti && { validator: node.reti.validator, node: node.reti.node, slots: node.reti.slots },
    deposit: reuse ? 0 : permitDeposit(node.kind, node.members.length, gate.tiers),
    minFee,
    mode,
    markers: gate.tiers ? markerKeys(node.kind, node.key, node.members) : [],
  }
}

/** Only the gate program and delegation registry this release pins are driven through its ARC-56. */
export function programCheck(chain: Chain): void {
  const { gate } = chain
  if (gate.program.kind !== 'current')
    throw new Refusal(
      `gate ${gate.id} runs ${gate.program.kind === 'older' ? `the ${gate.program.name} program` : 'a program this release does not pin'}; this page builds only for the current one`,
    )
  if (gate.registryPinned === 'unknown')
    throw new Refusal(`delegation registry ${gate.delegation} runs a program this release does not pin`)
}

export interface CancelInput {
  kind: 'native' | 'reti'
  gate: number
  delegation: number
  reti: number
  sender: string
  /** Native: sorted member keys. */
  members: Uint8Array[]
  /** Native: grants in member order, or empty for a member's own cancel. Réti: the grant recorded in the permit. */
  grants: Uint8Array[]
  key: Uint8Array
  reti_?: { validator: bigint; node: number; slots: Uint8Array; owner: boolean }
  /** Bytes of every box the call reads besides the calendar: permit, receipt, grants, Réti record (I/O quota). */
  boxBytes: number
  /** Format 3: the markers an unstarted booking's cancel rewrites (updater.algo.ts cancelBooking, markStarts). */
  markers: Uint8Array[]
  /** Format 4: the release box t ‖ target the stale check reads and the level record l ‖ key cancelBooking checks. */
  release: Uint8Array
  level: Uint8Array
  /** Format 4: the receipt's payer, who gets the box rent back by an inner payment (refund). */
  payer: string | null
  refund: boolean
  /** Program bytes above 8,192 charged to the group's box read budget (format 5: 363). */
  excess: number
  /** Format 4: a stale booking anyone may cancel; the gate then checks no grant and calls no registry. */
  stale: boolean
  minFee: number
}

/**
 * cancel(members, grants) or cancelReti(validator, node, slots, grant), with the permit, receipt and calendar boxes,
 * the release box and level record (format 4: the stale check and the refund read them), the format 3 markers
 * (m ‖ account or m ‖ Réti key, 16 bytes each), the registry resources the call reads, the receipt's payer when
 * someone else cancels, and empty box references to cover the box read budget: the 3,200-byte calendar and the other
 * boxes, plus a format 5 program's 363 bytes above 8,192. The access list holds at most 16 entries: when the call
 * would need more (a native node of several accounts cancelled by B), the markers and any remaining empty references
 * go into a resources() call before it, as bookings carry four or five markers (lib/booking-request.sh).
 * Fee: one minimum fee, plus one for each inner call the gate makes (registry grant lookups, Réti getters) and one for
 * the refund payment of a format 4 receipt.
 */
export function cancelGroup(i: CancelInput, sp: algosdk.SuggestedParams): algosdk.Transaction[] {
  const core = [i.key, receiptKey(i.key), calendarKey, i.release, i.level]
  const foreign = i.grants.map((name) => ({ appId: i.delegation, name }))
  let inner = i.grants.length
  const apps = i.grants.length ? [i.delegation] : []
  if (i.stale) {
    foreign.splice(0)
    apps.splice(0)
    inner = 0
  } else if (i.reti_) {
    apps.push(i.reti)
    foreign.push({ appId: i.reti, name: retiValidatorKey(i.reti_.validator) })
    inner = i.reti_.owner ? 1 : 3
    if (i.reti_.owner) foreign.splice(0, i.grants.length)
    if (i.reti_.owner) apps.splice(0, apps.length, i.reti)
  }
  if (i.refund) inner += 1
  const accounts = i.payer && i.payer !== i.sender ? [i.payer] : []
  const bytes = calendarBytes + i.boxBytes + 16 * i.markers.length + i.excess
  const refs = core.length + i.markers.length + foreign.length
  const pad = Math.max(0, Math.ceil(bytes / 1024) - refs)
  const fixed = core.length + foreign.length + apps.length + accounts.length
  const split = fixed + i.markers.length > maxAccess
  const own = split ? core : [...core, ...i.markers]
  const room = Math.max(0, maxAccess - fixed - (split ? 0 : i.markers.length))
  const empty = () => new Uint8Array(0)
  const inlinePad = Math.min(pad, room)
  const extra = split ? [...i.markers] : []
  extra.push(...Array.from({ length: pad - inlinePad }, empty))
  const args = i.reti_
    ? [i.reti_.validator, BigInt(i.reti_.node), i.reti_.slots, i.grants[0] as Uint8Array]
    : [concat(i.members), concat(i.grants)]
  const app = (note: Uint8Array) =>
    call(
      {
        method: i.reti_ ? 'cancelReti' : 'cancel',
        args,
        sender: i.sender,
        accounts,
        apps,
        foreignBoxes: foreign,
        boxes: [...own, ...Array.from({ length: inlinePad }, empty)],
        fee: (1 + inner) * i.minFee,
        note,
        access: true,
        appId: i.gate,
      },
      { ...sp, genesisID: '' },
    )
  return assemble({ sender: i.sender, gate: i.gate, extra, deposit: 0, minFee: i.minFee }, app, sp)
}

/** The most entries one application call's access list holds (accounts, apps and boxes together). */
export const maxAccess = 16

/**
 * updater.algo.ts stale(): a booking the node can no longer install. One of an earlier pause cycle; a manual one whose
 * window ended or expiry passed (a finished automatic one stays for its rebooks); a normal, binary-only or automatic
 * one whose release was removed or reapproved (early bookings have no approval to compare).
 */
export function stale(chain: Chain, permit: Permit): boolean {
  const { gate } = chain
  if (permit.cycle !== gate.cycle) return true
  if (permit.kind !== 3 && (permit.end <= BigInt(gate.time) || permit.until < BigInt(gate.round))) return true
  if (permit.kind === 1) return false
  const release = chain.releases.find((r) => !r.early && equal(r.target, permit.target))
  return !release || !equal(release.approvalId, permit.approvalId)
}

/** Who may cancel: B with the live grants, any native member alone (empty grants), the Réti owner, or B for Réti. */
export function cancelInput(chain: Chain, node: Node, sender: string, minFee: number): CancelInput {
  const { gate } = chain
  programCheck(chain)
  const permit = node.permit
  if (!permit) throw new Refusal('this node has no booking to cancel')
  const permitBytes = (node.kind === 'reti' ? 288 : 200 + 32 * node.members.length) + (gate.tiers ? 1 : 0)
  const memberAddrs = node.members.map((m) => algosdk.encodeAddress(m))
  const receiptBytes = node.receipt?.payer ? 56 : 16
  const released = chain.releases.some((r) => !r.early && equal(r.target, permit.target))
  const base = {
    kind: node.kind,
    gate: gate.id,
    delegation: gate.delegation,
    reti: gate.reti,
    sender,
    members: node.members,
    key: node.key,
    // permit, receipt, and (when passed) grant records and the Réti validator record
    boxBytes:
      permitBytes +
      receiptBytes +
      105 * permit.grants.length +
      (node.reti?.recordBytes ?? 0) +
      (released ? 97 : 0) +
      (node.level ? 99 + 32 * node.level.grants.length : 0),
    minFee,
    markers: gate.tiers ? markerKeys(node.kind, node.key, node.members) : [],
    release: releaseKey(permit.target),
    level: levelKey(node.key),
    payer: node.receipt?.payer ?? null,
    // cancelBooking pays the rent back (0 for a 16-byte receipt) unless the booking is automatic or a level record
    // keeps the rent prepaid.
    refund: node.receipt !== null && permit.kind !== 3 && node.level === null,
    excess: gate.excess,
    stale: stale(chain, permit),
  }
  // Format 4: anyone may cancel a stale booking, with any grants; the call then reads no grant.
  if (base.stale) {
    const reti_ = node.reti && {
      validator: node.reti.validator,
      node: node.reti.node,
      slots: permit.slots ?? node.reti.slots,
      owner: false,
    }
    return node.reti
      ? { ...base, grants: [permit.grants[0] as Uint8Array], reti_: reti_ as NonNullable<typeof reti_> }
      : { ...base, grants: [] }
  }
  if (node.reti) {
    const owner = sender === node.reti.owner
    if (!owner && sender !== permit.delegate)
      throw new Refusal('only the Réti validator owner or delegate B can cancel')
    return {
      ...base,
      grants: [permit.grants[0] as Uint8Array],
      reti_: { validator: node.reti.validator, node: node.reti.node, slots: permit.slots ?? node.reti.slots, owner },
    }
  }
  if (memberAddrs.includes(sender)) return { ...base, grants: [] }
  if (sender === permit.delegate) {
    // The gate rechecks the grants the permit recorded; each must still be live.
    const usable = permit.grants.every((id) => chain.grants.some((g) => equal(g.id, id) && live(g, gate.round)))
    if (!usable) throw new Refusal('a booked grant is revoked or expired: a member must cancel with its own account')
    return { ...base, grants: permit.grants }
  }
  throw new Refusal('connect delegate B or one of the member accounts to cancel')
}

/** The window a permit holds, as the gate assigned it. */
export function windowText(start: bigint, end: bigint, weight: bigint): string {
  const f = (s: bigint) => new Date(Number(s) * 1000).toISOString().slice(11, 16)
  const day = new Date(Number(start) * 1000).toISOString().slice(0, 10)
  const kind =
    weight > smallMarker ? 'small-validator start' : `${(Number(weight) / 10_000).toFixed(2)}% of online stake reserved`
  return `${day} ${f(start)}–${f(end)} UTC · ${kind}`
}
