// Governance history: decodes the gate's calls (method by selector from the release's ARC-56, ARC-28 events from
// the logs) and derives what the view lists: history items, proposals (ballot hash → what it approves), decisions,
// holds and attestations. Ballots on chain are only hashes, so a proposal's target and manifest come from here.
// Loaded lazily (algosdk) after the status has rendered.
import { sha256 } from '@noble/hashes/sha2.js'
import algosdk from 'algosdk'
import { hex } from '../chain'
import arc56 from '../generated/Updater.arc56.json'
import { type DecodedEvent, eventDecoder, itob } from '../tx'
import type { GateCall } from './source'
import { verdictName } from './tally'

export type Value = bigint | number | string | boolean | Uint8Array | Value[]

export interface Abi {
  bySelector: Map<string, algosdk.ABIMethod>
  selector(name: string): Uint8Array | null
  decodeEvent(log: Uint8Array): DecodedEvent | null
}

type MethodJson = ConstructorParameters<typeof algosdk.ABIMethod>[0]
export function makeAbi(arc: unknown): Abi {
  const methods = (arc as { methods: MethodJson[] }).methods.map((m) => new algosdk.ABIMethod(m))
  const bySelector = new Map(methods.map((m) => [hex(m.getSelector()), m]))
  return {
    bySelector,
    selector: (name) => methods.find((m) => m.name === name)?.getSelector() ?? null,
    decodeEvent: eventDecoder(arc as Parameters<typeof eventDecoder>[0]),
  }
}

export const releaseAbi = (): Abi => makeAbi(arc56)

/** byte[N] and byte[] decode as number arrays; turn them back into bytes. */
function norm(v: algosdk.ABIValue): Value {
  if (Array.isArray(v)) {
    if (v.length > 0 && v.every((x) => typeof x === 'number')) return Uint8Array.from(v as number[])
    return v.map(norm)
  }
  if (v instanceof Uint8Array || typeof v === 'bigint' || typeof v === 'string' || typeof v === 'boolean') return v
  if (typeof v === 'number') return v
  return String(v)
}

export interface GateEvent {
  name: string
  values: Value[]
}

export interface DecodedCall extends GateCall {
  /** Method name, or null when the selector is not in the ARC-56 (an older or newer program). */
  method: string | null
  args: Value[]
  events: GateEvent[]
}

export function decodeCall(call: GateCall, abi: Abi): DecodedCall {
  const m = call.appArgs[0] ? abi.bySelector.get(hex(call.appArgs[0])) : undefined
  let args: Value[] = []
  if (m && call.appArgs.length === m.args.length + 1) {
    try {
      args = m.args.map((a, i) => norm((a.type as algosdk.ABIType).decode(call.appArgs[i + 1] as Uint8Array)))
    } catch {
      args = []
    }
  }
  const events: GateEvent[] = []
  for (const log of call.logs) {
    const e = abi.decodeEvent(log)
    if (e) events.push({ name: e.name, values: Object.values(e.args).map(norm) })
  }
  return { ...call, method: m?.name ?? null, args, events }
}

/** A part of a history line: text, a release digest (the view labels it from its manifest), or an address. */
export type Part = string | { target: string } | { addr: string }

export interface HistoryItem {
  round: number
  time: number
  txid: string
  sender: string
  kind: string
  parts: Part[]
}

export interface Proposal {
  /** Hex of the approve ballot: sha256(selector ‖ sequence ‖ payload). */
  ballot: string
  sequence: bigint
  method: string
  args: Value[]
  /** Release digests (hex) for approveRelease, removeRelease and reject. */
  target?: string
  manifest?: string
  parts: Part[]
  firstRound: number
  decided?: { round: number; txid: string }
}

export interface Attestation {
  round: number
  txid: string
  by: string
  automated: boolean
  target: string
  manifest: string
  verdict: number
  report: string
}

export interface Model {
  items: HistoryItem[]
  proposals: Map<string, Proposal>
  attestations: Attestation[]
  /** Release decisions by target digest (hex): the latest approval. */
  approvals: Map<string, { round: number; txid: string; sequence: bigint; manifest: string }>
  /** Calls whose method the ARC-56 does not know (another program's). */
  unknown: number
}

const h = (v: Value | undefined): string => (v instanceof Uint8Array ? hex(v) : '')
const n = (v: Value | undefined): bigint => (typeof v === 'bigint' ? v : BigInt(Number(v ?? 0)))
const addrs = (v: Value | undefined): Part[] =>
  Array.isArray(v) ? v.flatMap((a, i) => [...(i ? [', '] : []), { addr: String(a) }]) : []

/** What a vote asks for, from the method and its decoded arguments (the sequence comes first). */
export function describe(method: string, args: Value[]): Part[] {
  switch (method) {
    case 'approveRelease':
      return ['approve release ', { target: h(args[1]) }]
    case 'removeRelease':
      return ['remove release ', { target: h(args[1]) }]
    case 'replaceAdmins':
      return [`replace the admins with ${Array.isArray(args[1]) ? args[1].length : '?'} seats: `, ...addrs(args[1])]
    case 'rotateGuardian':
      return ['make ', { addr: String(args[1]) }, ' the guardian']
    case 'setSmallPolicy':
      return [
        `small-validator policy ${n(args[1])} / ${n(args[2])} per hour below ${(Number(n(args[3])) / 10_000).toFixed(4)}% of online stake`,
      ]
    case 'setGrowthReserve':
      return [`growth reserve ${Number(n(args[1])) / 100}%`]
    case 'setHoldRounds':
      return [`hold length ${n(args[1]).toLocaleString('en')} rounds`]
    case 'setAutoAttesters':
      return Array.isArray(args[1]) && args[1].length
        ? ['automated attesters: ', ...addrs(args[1])]
        : ['no automated attesters']
    case 'resume':
      return ['resume installations']
    default:
      return [method]
  }
}

/** sha256(approveRelease selector ‖ sequence ‖ target ‖ manifest): what a reject ballot stands against. */
export function releaseBallot(abi: Abi, sequence: bigint, target: Uint8Array, manifest: Uint8Array): string {
  const sel = abi.selector('approveRelease')
  if (!sel) return ''
  const b = new Uint8Array(4 + 8 + 64)
  b.set(sel)
  b.set(itob(sequence), 4)
  b.set(target, 12)
  b.set(manifest, 44)
  return hex(sha256(b))
}

const decisions = new Set([
  'ReleaseApproved',
  'ReleaseRemoved',
  'RosterChanged',
  'GuardianChanged',
  'SmallPolicyChanged',
  'GrowthReserveChanged',
  'HoldRoundsChanged',
  'AutoAttestersChanged',
  'Resumed',
])

/** Derives the history model from calls in any order (deduplicated by transaction id). */
export function derive(input: GateCall[], abi: Abi): Model {
  const seen = new Set<string>()
  const calls = input
    .filter((c) => !seen.has(c.txid) && seen.add(c.txid))
    .sort((a, b) => a.round - b.round)
    .map((c) => decodeCall(c, abi))
  const model: Model = { items: [], proposals: new Map(), attestations: [], approvals: new Map(), unknown: 0 }
  const item = (c: DecodedCall, kind: string, parts: Part[]) =>
    model.items.push({ round: c.round, time: c.time, txid: c.txid, sender: c.sender, kind, parts })
  const proposal = (c: DecodedCall, ballot: string, sequence: bigint, method: string, args: Value[]) => {
    let p = model.proposals.get(ballot)
    if (!p) {
      const release = method === 'approveRelease' || method === 'removeRelease'
      p = {
        ballot,
        sequence,
        method,
        args,
        target: release ? h(args[1]) : undefined,
        manifest: method === 'approveRelease' ? h(args[2]) : undefined,
        parts: describe(method, args),
        firstRound: c.round,
      }
      model.proposals.set(ballot, p)
    }
    return p
  }
  for (const c of calls) {
    if (c.create) {
      const admins = Array.isArray(c.args[0]) ? c.args[0].length : '?'
      item(c, 'create', [
        'Gate created by ',
        { addr: c.sender },
        `: ${admins} seats, guardian `,
        { addr: String(c.args[1] ?? '?') },
        `, Réti registry ${n(c.args[2])}`,
      ])
      continue
    }
    if (!c.method) {
      model.unknown++
      continue
    }
    let voted: Proposal | undefined
    for (const e of c.events) {
      const v = e.values
      switch (e.name) {
        case 'Vote': {
          voted = proposal(c, h(v[2]), n(v[0]), c.method, c.args)
          item(c, 'vote', [`Seat ${n(v[1])} voted `, ...voted.parts, ` at sequence ${n(v[0])}`])
          break
        }
        case 'Rejected': {
          const target = v[2] as Uint8Array
          const manifest = v[3] as Uint8Array
          const ballot = releaseBallot(abi, n(v[0]), target, manifest)
          proposal(c, ballot, n(v[0]), 'approveRelease', [n(v[0]), target, manifest])
          item(c, 'reject', [`Seat ${n(v[1])} voted reject `, { target: hex(target) }, ` at sequence ${n(v[0])}`])
          break
        }
        case 'Held':
          item(c, 'hold', [
            `Seat ${n(v[0])} held `,
            { target: h(v[1]) },
            ` until round ${n(v[2]).toLocaleString('en')}`,
          ])
          break
        case 'HoldEnded':
          item(c, 'hold-end', [{ addr: String(v[0]) }, ' ended its hold on ', { target: h(v[1]) }])
          break
        case 'VoteWithdrawn':
          item(c, 'withdraw', [`Seat ${n(v[1])} withdrew its vote at sequence ${n(v[0])}`])
          break
        case 'Abstained':
          item(c, 'abstain', [`Seat ${n(v[1])} abstained at sequence ${n(v[0])} (marked active, ballot kept)`])
          break
        case 'CheckedIn':
          item(c, 'check-in', [`Seat ${n(v[0])} checked in`])
          break
        case 'Attested': {
          const a: Attestation = {
            round: c.round,
            txid: c.txid,
            by: String(v[0]),
            automated: n(v[1]) === 1n,
            target: h(v[2]),
            manifest: h(v[3]),
            verdict: Number(n(v[4])),
            report: h(v[5]),
          }
          model.attestations.push(a)
          item(c, 'attest', [
            { addr: a.by },
            a.automated ? ' (automated) attested ' : ' attested ',
            `${verdictName(a.verdict)} on `,
            { target: a.target },
            ` · report ${a.report.slice(0, 8)}…`,
          ])
          break
        }
        case 'Paused':
          item(c, 'pause', [{ addr: String(v[1]) }, ` paused installations (cycle ${n(v[0])})`])
          break
        default:
          if (decisions.has(e.name)) {
            const seq = e.name === 'Resumed' ? (voted?.sequence ?? 0n) : n(v[0])
            if (voted) voted.decided = { round: c.round, txid: c.txid }
            if (e.name === 'ReleaseApproved')
              model.approvals.set(h(v[1]), { round: c.round, txid: c.txid, sequence: seq, manifest: h(v[2]) })
            if (e.name === 'ReleaseRemoved') model.approvals.delete(h(v[1]))
            item(c, 'decision', ['Decided: ', ...(voted?.parts ?? [e.name]), ` · sequence ${seq} → ${seq + 1n}`])
          }
      }
    }
  }
  model.items.reverse()
  return model
}
