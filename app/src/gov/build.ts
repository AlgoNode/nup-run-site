// Builds every governor call from fresh chain state: the live sequence, the caller's hold pointer and the target's
// hold table. Box references, flat fees and the hold deposit follow the contract and the CLI (OPERATIONS.md
// "Governor commands", tests/governance.sh method_refs). Also computes the ballot a vote joins and the tally after it.
import { sha256 } from '@noble/hashes/sha2.js'
import type algosdk from 'algosdk'
import { application, boxValue, concat, equal, hex, itob, short, status, utf8 } from '../chain'
import { cfg } from '../config'
import {
  activeHolds,
  decodeGlobal,
  decodeHoldTable,
  decodeReleaseBox,
  type GateState,
  type HoldEntry,
  hasMethod,
  holdKey,
  num,
  proposalDeposit,
  proposalKey,
  releaseKey,
} from '../contract'
import { needed } from '../read/tally'
import { algod, appAddress, call, group, method, payment, suggested } from '../tx'
import type { KnownRelease } from './GovActions'
import { approvedOf, lists, readProposal } from './propose'

export interface Live {
  round: bigint
  state: GateState
  sequence: bigint
  cycle: bigint
}

export async function readLive(): Promise<Live> {
  const [s, app] = await Promise.all([status(), application(cfg.appId)])
  const state = decodeGlobal(app.params)
  return {
    round: BigInt(s['last-round']),
    state,
    sequence: num(state, 'sequence') ?? 0n,
    cycle: num(state, 'cycle') ?? 0n,
  }
}

/** The hold table H<target>; null when the box does not exist. */
export async function holdTable(target: Uint8Array): Promise<HoldEntry[] | null> {
  const value = await boxValue(cfg.appId, holdKey(target))
  return value && decodeHoldTable(value)
}

// hold(): a new table pays for its name and first entry, a later hold for one more 40-byte entry.
export const holdDeposit = (tableExists: boolean): number => (tableExists ? 400 * 40 : 2500 + 400 * (33 + 40))
const holdTableMax = 1280 / 40

/** Approved releases from the gate's t<target> boxes (value: approval txid ‖ manifest digest). */
export async function approvedReleases(): Promise<KnownRelease[]> {
  const { boxes } = await algod.getApplicationBoxes(cfg.appId).do()
  const names = boxes.map((b) => b.name).filter((n) => n.length === 33 && n[0] === 0x74)
  return Promise.all(
    names.map(async (n) => {
      const { value } = await algod.getApplicationBoxByName(cfg.appId, n).do()
      const r = decodeReleaseBox(n, value)
      return r && { target: r.target, manifest: r.manifest, approved: true }
    }),
  ).then((rs) => rs.filter((r) => r !== null))
}

export interface ReleaseCheck {
  /** Running holds by other addresses: approval is refused while any exists. */
  others: HoldEntry[]
  /** The caller's own running hold on this target. */
  mine: HoldEntry | null
  /** The caller held this digest before; a second hold is refused. */
  used: boolean
  full: boolean
  exists: boolean
}

export async function releaseCheck(target: Uint8Array, sender: string, round: bigint): Promise<ReleaseCheck> {
  const table = hasMethod('hold') ? await holdTable(target) : null
  const t = table ?? []
  const running = activeHolds(t, round)
  return {
    others: running.filter((e) => e.holder !== sender),
    mine: running.find((e) => e.holder === sender) ?? null,
    used: t.some((e) => e.holder === sender),
    full: t.length >= holdTableMax,
    exists: table !== null,
  }
}

/** sha256(selector ‖ itob(sequence) ‖ payload); the payload is the remaining arguments, or itob(cycle) for resume. */
export function ballot(appArgs: Uint8Array[], payload?: Uint8Array): Uint8Array {
  return sha256(concat(payload ? [appArgs[0] as Uint8Array, appArgs[1] as Uint8Array, payload] : appArgs))
}

export function releaseBallot(sequence: bigint, target: Uint8Array, manifest: Uint8Array): Uint8Array {
  const m = method('approveRelease')
  if (!m) throw new Error('no approveRelease in this release')
  return ballot([m.getSelector(), itob(sequence), target, manifest])
}

export interface Tally {
  approvals: number
  rejects: number
  needed: number
  seats: number
  passes: boolean
}

const same = (a: Uint8Array | null | undefined, b: Uint8Array) => !!a && equal(a, b)

/** The contract's count: approvals must exceed seats/2 plus the rejects, which count with 5 or more seats only. */
export function tally(slots: (Uint8Array | null)[], b: Uint8Array, countRejects: boolean): Tally {
  const seats = slots.length
  const approvals = slots.filter((s) => same(s, b)).length
  const against = concat([utf8('-'), b])
  const rejects = countRejects && seats >= 5 ? slots.filter((s) => same(s, against)).length : 0
  const need = needed(seats, rejects)
  return { approvals, rejects, needed: need, seats, passes: approvals >= need }
}

export const tallyText = (t: Tally): string =>
  `${t.approvals} approve${t.rejects ? ` · ${t.rejects} reject` : ''} · needs ${t.needed} of ${t.seats}${t.passes ? ' · this vote decides' : ''}`

/** A governor call by its ARC-56 name; `args` leave out the leading sequence, which the build reads live. */
export interface Action {
  method: string
  args: algosdk.ABIValue[]
  /** The release a sequence-only vote (abstain, withdraw) or a hold is about, for the tally shown. */
  release?: { target: Uint8Array; manifest?: Uint8Array }
}

export interface Review {
  txns: algosdk.Transaction[]
  summary: [string, string][]
  /** Set when the contract will refuse the call, with the reason. */
  refusal?: string
  /** The refusal is certain from chain state: the page stops before simulating. */
  blocking?: boolean
}

/** The group and its summary for TxFlow; a certain refusal stops here with the contract's own words. */
export async function review(
  a: Action,
  sender: string,
): Promise<{ txns: algosdk.Transaction[]; summary: [string, string][] }> {
  const r = await build(a, sender)
  if (r.blocking) throw new Error(r.refusal)
  return { txns: r.txns, summary: r.summary }
}

// Votes about releases end the caller's running hold, so they must reference its hold table.
const endsHoldMethods = ['approveRelease', 'reject', 'withdrawVote', 'hold']
const lightMethods = ['abstain', 'checkIn', 'pause', 'attestRelease']
const roundsText = (r: bigint) => {
  const h = (Number(r) * 2.8) / 3600
  return h < 1
    ? `about ${Math.max(1, Math.round(h * 60))} min`
    : `about ${h < 48 ? Math.round(h) : Math.round(h / 24) * 24} h`
}
const formatArg = (v: algosdk.ABIValue): string =>
  v instanceof Uint8Array
    ? short(hex(v), 6)
    : Array.isArray(v)
      ? `[${v.map((x) => short(String(x), 4)).join(', ')}]`
      : String(v)

export async function build(a: Action, sender: string): Promise<Review> {
  const m = method(a.method)
  if (!m) throw new Error(`this gate's program has no ${a.method}`)
  const [live, sp] = await Promise.all([readLive(), suggested()])
  const { state, round } = live
  const sequenced = m.args[0]?.name === 'sequence'
  const args = sequenced ? [live.sequence, ...a.args] : a.args
  const arg = (name: string) => args[m.args.findIndex((x) => x.name === name)] as Uint8Array | undefined
  const target = arg('target') ?? a.release?.target
  const manifest = arg('manifest') ?? a.release?.manifest
  const holds = hasMethod('hold')
  const seat = state.seats.indexOf(sender)
  const rows: [string, string][] = [
    ['Call', `${a.method}(${m.args.map((x, i) => `${x.name}=${formatArg(args[i] as algosdk.ABIValue)}`).join(', ')})`],
    ['From', seat >= 0 ? `seat ${seat} · ${short(sender)}` : short(sender)],
  ]
  let refusal: string | undefined
  let blocking = false
  const proposals = hasMethod('proposeRelease')

  // Box references, in the CLI's order: the release table, the target's hold table, the running hold's table.
  const boxes: Uint8Array[] = []
  if (target && (a.method === 'approveRelease' || a.method === 'removeRelease')) boxes.push(releaseKey(target))
  if (holds && target && ['approveRelease', 'reject', 'hold'].includes(a.method)) boxes.push(holdKey(target))
  // Gates with proposals: approveRelease reads the manifest's proposal, proposeRelease writes it.
  if (proposals && manifest && ['approveRelease', 'proposeRelease'].includes(a.method))
    boxes.push(proposalKey(manifest))
  const pointer = state.holds.get(sender)
  const running = holds && pointer && pointer.until > round ? pointer : null
  const endsHold = !!running && endsHoldMethods.includes(a.method)
  if (running && endsHold) {
    const b = holdKey(running.target)
    if (!boxes.some((x) => same(x, b))) boxes.push(b)
    rows.push([
      'Ends your hold',
      `on ${short(hex(running.target), 6)} (until round ${running.until.toLocaleString('en')}): ${
        target && same(running.target, target) && a.method === 'approveRelease'
          ? 'your approval of the held release ends it and counts at once'
          : 'a vote about releases ends the hold you placed'
      }`,
    ])
  }

  // The hold table decides the deposit, refusals and what blocks approval.
  const txns: algosdk.Transaction[] = []
  if (target && holds && ['approveRelease', 'hold'].includes(a.method)) {
    const check = await releaseCheck(target, sender, round)
    for (const e of check.others) {
      const s = state.seats.indexOf(e.holder)
      rows.push([
        'On hold',
        `by ${s >= 0 ? `seat ${s}` : short(e.holder)} until round ${e.until.toLocaleString('en')} (${roundsText(e.until - round)})`,
      ])
    }
    if (a.method === 'approveRelease' && check.others.length)
      refusal = 'release on hold: another address holds this release, so the contract refuses approval until it ends'
    if (a.method === 'hold') {
      const length = num(state, 'holdRounds') ?? 0n
      rows.push(['Hold until', `round ${(round + length).toLocaleString('en')} (${roundsText(length)})`])
      const deposit = holdDeposit(check.exists)
      rows.push(['Box deposit', `${(deposit / 1e6).toFixed(4)} ALGO, paid in the same group, not refunded`])
      if (check.used) refusal = 'hold already used: each address can hold a digest once'
      else if (check.full) refusal = 'hold table full: 32 holds on this digest'
      txns.push(payment(sender, appAddress(), deposit, sp))
    }
  }

  if (proposals && target && manifest && a.method === 'approveRelease') {
    const [p, approved] = await Promise.all([readProposal(manifest), approvedReleases()])
    if (!lists(p, target)) {
      refusal = `release not proposed: ${p ? `the proposal of manifest ${short(hex(manifest), 6)} does not list this digest` : `manifest ${short(hex(manifest), 6)} has no release proposal`}`
      blocking = true
    } else if (p) {
      const done = approvedOf(p, approved).length
      rows.push([
        'Release proposal',
        `version ${p.version} · one vote approves one binary · ${done} of ${p.digests.length} digests approved, ${p.digests.length - done} open`,
      ])
    }
  }
  if (a.method === 'proposeRelease' && manifest) {
    const count = (args[4] as Uint8Array).length / 32
    const existing = await readProposal(manifest)
    rows.push(
      ['Version', args.slice(0, 3).join('.')],
      ['Digests', `${count}`],
      [
        'Deposit',
        `${(proposalDeposit(count) / 1e6).toFixed(4)} ALGO to the gate, paid in the same group, not refunded`,
      ],
    )
    if (existing) {
      refusal = `manifest already proposed (version ${existing.version})`
      blocking = true
    }
    txns.push(payment(sender, appAddress(), proposalDeposit(count), sp))
  }

  const mult =
    a.method === 'replaceAdmins'
      ? 30
      : lightMethods.includes(a.method) || (a.method === 'withdrawVote' && !endsHold)
        ? 1
        : 20
  const fee = mult * Number(sp.minFee)
  const txn = call({ method: a.method, args, sender, boxes, fee }, sp)
  txns.push(txn)

  // The ballot this vote joins and the tally after it, from the live slots with the caller's slot replaced.
  const slots = [...state.ballots]
  const appArgs = [...(txn.applicationCall?.appArgs ?? [])]
  let b: Uint8Array | null = null
  let rejects = false
  let mine: Uint8Array | null | undefined
  if (target && manifest && ['approveRelease', 'reject', 'hold', 'abstain', 'withdrawVote'].includes(a.method)) {
    b = releaseBallot(live.sequence, target, manifest)
    rejects = true
    mine = {
      approveRelease: b,
      reject: concat([utf8('-'), b]),
      hold: null,
      withdrawVote: null,
      abstain: undefined,
    }[a.method]
  } else if (sequenced && !['abstain', 'withdrawVote'].includes(a.method)) {
    b = ballot(appArgs, a.method === 'resume' ? itob(live.cycle) : undefined)
    mine = b
  } else if (a.method === 'withdrawVote') mine = null
  if (seat >= 0 && mine !== undefined) slots[seat] = mine
  if (b) {
    const t = tally(slots, b, rejects)
    rows.push(['Ballot', `${short(hex(b), 6)} at sequence ${live.sequence}`])
    // Only a vote that writes this ballot can execute the decision.
    rows.push(['Tally after this vote', tallyText({ ...t, passes: t.passes && mine === b })])
    if (rejects && t.seats < 5) rows.push(['Rejects', 'with 3 seats a reject only takes back that seat’s approval'])
  } else if (seat >= 0 && mine === null && state.ballots[seat])
    rows.push(['Ballot', 'your vote at this sequence is cleared'])
  if (a.method === 'abstain') rows.push(['Effect', 'marks your seat active; your earlier ballot keeps counting'])
  if (boxes.length)
    rows.push([
      'Boxes',
      boxes.map((x) => `${String.fromCharCode(x[0] as number)}${short(hex(x.slice(1)), 4)}`).join(', '),
    ])
  rows.push(['Fee', `${(fee / 1e6).toFixed(3)} ALGO (covers the contract's budget top-ups)`])
  if (refusal) rows.push(['Contract will refuse', refusal])
  return { txns: group(txns), summary: rows, refusal, blocking }
}
