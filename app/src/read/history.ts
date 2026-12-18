// Governance history: decodes the gate's calls (method by selector from the release's ARC-56, ARC-28 events from
// the logs) and derives what the view lists: history items, proposals (ballot hash → what it approves), decisions,
// holds, attestations and release proposals (ReleaseProposed: the on-chain version of a manifest). Release lines carry
// the digest and manifest they are about, so read/versions.ts can group them by version. Ballots on chain are only hashes, so a proposal's target and manifest come from here.
// Loaded lazily (algosdk) after the status has rendered.
import { sha256 } from '@noble/hashes/sha2.js'
import algosdk from 'algosdk'
import { concat, hex, itob, u64 } from '../chain'
import { bundleId, flagText, upgradeTargets } from '../contract'
import arc56 from '../generated/Updater.arc56.json'
import { type DecodedEvent, eventDecoder } from '../tx'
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
  /** The release digest (hex) and manifest the line is about, when it is about a release. */
  target?: string
  manifest?: string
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
  /** The voted bundle's release flags (approveRelease and reject on release-tiers programs). */
  flags?: number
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
  /** The bundle's flags the attestation names (release-tiers programs). */
  flags?: number
  verdict: number
  report: string
}

/** A ReleaseProposed event: who proposed which version for a manifest and its digests (all hex). */
export interface ProposedEvent {
  round: number
  txid: string
  by: string
  automated: boolean
  version: string
  manifest: string
  digests: string[]
  /** Release flags and platform masks per digest (release-tiers programs; masks empty before). */
  flags: number | null
  masks: bigint[]
}

export interface Model {
  items: HistoryItem[]
  proposals: Map<string, Proposal>
  attestations: Attestation[]
  /** Release bundles by bundleId (manifest hex and flags), from their ReleaseProposed events. */
  released: Map<string, ProposedEvent>
  /** Release decisions by target digest (hex): the latest approval and the flags it carried. */
  approvals: Map<string, { round: number; txid: string; sequence: bigint; manifest: string; flags?: number }>
  /** Calls whose method the ARC-56 does not know (another program's). */
  unknown: number
}

const h = (v: Value | undefined): string => (v instanceof Uint8Array ? hex(v) : '')
const flagsOf = (v: Value | undefined): number | undefined =>
  typeof v === 'bigint' || typeof v === 'number' ? Number(v) : undefined
const withFlags = (f: number | undefined): string => (f === undefined ? '' : ` (${flagText(f)})`)
const n = (v: Value | undefined): bigint => (typeof v === 'bigint' ? v : BigInt(Number(v ?? 0)))
const addrs = (v: Value | undefined): Part[] =>
  Array.isArray(v) ? v.flatMap((a, i) => [...(i ? [', '] : []), { addr: String(a) }]) : []

/** What a vote asks for, from the method and its decoded arguments (the sequence comes first). */
export function describe(method: string, args: Value[]): Part[] {
  switch (method) {
    case 'proposeRelease': {
      const d = args[4] instanceof Uint8Array ? args[4].length / 32 : '?'
      return [`propose release ${n(args[0])}.${n(args[1])}.${n(args[2])} (${d} digest${d === 1 ? '' : 's'})`]
    }
    case 'approveRelease':
      return ['approve release ', { target: h(args[1]) }, withFlags(flagsOf(args[3]))]
    case 'approveUpgrade': {
      const t = Number(n(args[1]))
      return t === 2
        ? ['give up contract upgrades for good']
        : [
            `upgrade ${upgradeTargets[t] ?? `target ${t}`} to approval program ${h(args[2]).slice(0, 12)}… (format ${n(args[8])})`,
          ]
    }
    case 'cancelUpgrade':
      return [`cancel the pending upgrade of ${upgradeTargets[Number(n(args[1]))] ?? 'an unknown target'}`]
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
    // Format 4 and later: one vote replaces setSmallPolicy, setGrowthReserve and setHoldRounds.
    case 'setPolicy':
      return [
        `policy: small validators ${n(args[1])} / ${n(args[2])} per hour below ${(Number(n(args[3])) / 10_000).toFixed(4)}% of online stake, growth reserve ${Number(n(args[4])) / 100}%, hold length ${n(args[5]).toLocaleString('en')} rounds`,
      ]
    // Format 5: the ballot binds sha256 of each script and the nup-local.html hash, so the line shows those.
    case 'setBootstrap': {
      const digest = (v: Value | undefined) => (v instanceof Uint8Array ? hex(sha256(v)).slice(0, 12) : '?')
      const local = args[3] instanceof Uint8Array ? new TextDecoder().decode(args[3]).slice(0, 12) : '?'
      return [
        `bootstrap scripts: install.sh sha256 ${digest(args[1])}…, install.ps1 sha256 ${digest(args[2])}…, nup-local.html sha256 ${local}…`,
      ]
    }
    case 'setAutoAttesters':
      return Array.isArray(args[1]) && args[1].length
        ? [
            'automated attesters: ',
            ...addrs(args[1]),
            ...(args[2] === undefined ? [] : [`; ${n(args[2])} vouch${n(args[2]) === 1n ? '' : 'es'} open early`]),
          ]
        : ['no automated attesters']
    case 'resume':
      return ['resume installations']
    default:
      return [method]
  }
}

/**
 * sha256(approveRelease selector ‖ sequence ‖ target ‖ manifest ‖ flags byte): what a reject ballot stands against.
 * `flags` is undefined for programs before release tiers, whose ballots carry no flags.
 */
export function releaseBallot(
  abi: Abi,
  sequence: bigint,
  target: Uint8Array,
  manifest: Uint8Array,
  flags?: number,
): string {
  const sel = abi.selector('approveRelease')
  if (!sel) return ''
  const tail = flags === undefined ? [] : [Uint8Array.of(flags)]
  return hex(sha256(concat([sel, itob(sequence), target, manifest, ...tail])))
}

const decisions = new Set([
  'ReleaseApproved',
  'ReleaseRemoved',
  'RosterChanged',
  'GuardianChanged',
  'SmallPolicyChanged',
  'GrowthReserveChanged',
  'HoldRoundsChanged',
  'PolicyChanged',
  'BootstrapChanged',
  'AutoAttestersChanged',
  'Resumed',
  'UpgradeApproved',
  'UpgradeCancelled',
])

/** Derives the history model from calls in any order (deduplicated by transaction id). */
export function derive(input: GateCall[], abi: Abi): Model {
  const seen = new Set<string>()
  const calls = input
    .filter((c) => !seen.has(c.txid) && seen.add(c.txid))
    .sort((a, b) => a.round - b.round)
    .map((c) => decodeCall(c, abi))
  const model: Model = {
    items: [],
    proposals: new Map(),
    attestations: [],
    released: new Map(),
    approvals: new Map(),
    unknown: 0,
  }
  const item = (c: DecodedCall, kind: string, parts: Part[], about?: { target?: string; manifest?: string }) =>
    model.items.push({
      round: c.round,
      time: c.time,
      txid: c.txid,
      sender: c.sender,
      kind,
      parts,
      ...(about?.target && { target: about.target }),
      ...(about?.manifest && { manifest: about.manifest }),
    })
  // Each seat's latest ballot: abstain and withdraw name only the seat, the line belongs to what it voted for.
  const lastVote = new Map<bigint, Proposal>()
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
        flags: method === 'approveRelease' ? flagsOf(args[3]) : undefined,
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
    // An application update with no method: the pre-minted app ID receiving its gate program (the minter's
    // placeholder allows one update), or an upgrade carried out outside the gate's own upgrade() method.
    if (c.update && !c.method) {
      item(c, 'upgrade', [{ addr: c.sender }, ' replaced the gate program (application update)'])
      continue
    }
    // A gate on a pre-minted app ID (format 5) is installed by one setup call instead of its create call.
    if (c.method === 'setup' && c.args.length === 5) {
      const admins = Array.isArray(c.args[0]) ? c.args[0].length : '?'
      item(c, 'create', [
        'Gate set up by ',
        { addr: c.sender },
        `: ${admins} seats, guardian `,
        { addr: String(c.args[1] ?? '?') },
        `, Réti registry ${n(c.args[2])}, delegation registry ${n(c.args[3])}, upgrade wait ${n(c.args[4]).toLocaleString('en')} s`,
      ])
      continue
    }
    if (!c.method) {
      model.unknown++
      continue
    }
    let voted: Proposal | undefined
    const seatVote = (seat: bigint, sequence: bigint) => {
      const p = lastVote.get(seat)
      return p?.sequence === sequence ? p : undefined
    }
    for (const e of c.events) {
      const v = e.values
      switch (e.name) {
        case 'Vote': {
          voted = proposal(c, h(v[2]), n(v[0]), c.method, c.args)
          lastVote.set(n(v[1]), voted)
          item(c, 'vote', [`Seat ${n(v[1])} voted `, ...voted.parts, ` at sequence ${n(v[0])}`], voted)
          break
        }
        case 'Rejected': {
          const target = v[2] as Uint8Array
          const manifest = v[3] as Uint8Array
          const flags = flagsOf(v[4])
          const ballot = releaseBallot(abi, n(v[0]), target, manifest, flags)
          const args = flags === undefined ? [n(v[0]), target, manifest] : [n(v[0]), target, manifest, BigInt(flags)]
          lastVote.set(n(v[1]), proposal(c, ballot, n(v[0]), 'approveRelease', args))
          item(
            c,
            'reject',
            [`Seat ${n(v[1])} voted reject `, { target: hex(target) }, withFlags(flags), ` at sequence ${n(v[0])}`],
            { target: hex(target), manifest: hex(manifest) },
          )
          break
        }
        case 'Held':
          item(
            c,
            'hold',
            [`Seat ${n(v[0])} held `, { target: h(v[1]) }, ` until round ${n(v[2]).toLocaleString('en')}`],
            { target: h(v[1]) },
          )
          break
        case 'HoldEnded':
          item(c, 'hold-end', [{ addr: String(v[0]) }, ' ended its hold on ', { target: h(v[1]) }], { target: h(v[1]) })
          break
        case 'VoteWithdrawn':
          item(c, 'withdraw', [`Seat ${n(v[1])} withdrew its vote at sequence ${n(v[0])}`], seatVote(n(v[1]), n(v[0])))
          break
        case 'Abstained':
          item(
            c,
            'abstain',
            [`Seat ${n(v[1])} abstained at sequence ${n(v[0])} (marked active, ballot kept)`],
            seatVote(n(v[1]), n(v[0])),
          )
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
            ...(c.method === 'attestRelease' && flagsOf(c.args[2]) !== undefined && { flags: flagsOf(c.args[2]) }),
          }
          model.attestations.push(a)
          item(
            c,
            'attest',
            [
              { addr: a.by },
              a.automated ? ' (automated) attested ' : ' attested ',
              `${verdictName(a.verdict)} on `,
              { target: a.target },
              ` · report ${a.report.slice(0, 8)}…`,
            ],
            a,
          )
          break
        }
        case 'ReleaseProposed': {
          const d = v[6] instanceof Uint8Array ? v[6] : new Uint8Array()
          const mk = v[8] instanceof Uint8Array ? v[8] : new Uint8Array()
          const flags = flagsOf(v[7]) ?? null
          const p: ProposedEvent = {
            round: c.round,
            txid: c.txid,
            by: String(v[0]),
            automated: n(v[1]) === 1n,
            version: `${n(v[2])}.${n(v[3])}.${n(v[4])}`,
            manifest: h(v[5]),
            digests: Array.from({ length: d.length / 32 }, (_, i) => hex(d.slice(32 * i, 32 * i + 32))),
            flags,
            masks: Array.from({ length: mk.length / 8 }, (_, i) => u64(mk, 8 * i)),
          }
          model.released.set(bundleId(p.manifest, flags), p)
          item(
            c,
            'propose',
            [
              { addr: p.by },
              p.automated ? ' (automated attester) proposed ' : ' proposed ',
              `release ${p.version}${flags === null ? '' : ` with ${flagText(flags)}`}: `,
              ...p.digests.flatMap((t, i): Part[] => [...(i ? [', '] : []), { target: t }]),
            ],
            { manifest: p.manifest },
          )
          break
        }
        case 'EarlyVouched':
          item(c, 'vouch', [`Automated attester u${n(v[2])} vouched for an early install of `, { target: h(v[0]) }], {
            target: h(v[0]),
            manifest: h(v[1]),
          })
          break
        case 'EarlyBlocked':
          item(c, 'early-block', ['The early path of ', { target: h(v[0]) }, ' is closed for good'], {
            target: h(v[0]),
          })
          break
        case 'Upgraded':
          item(c, 'upgrade', [
            `The gate was upgraded to approval program ${h(v[0]).slice(0, 12)}… (format ${n(v[3])}, source ${h(v[2]).slice(0, 12)}…)`,
          ])
          break
        case 'Renounced':
          item(c, 'renounce', ['Contract upgrades were given up for good'])
          break
        case 'Paused':
          item(c, 'pause', [{ addr: String(v[1]) }, ` paused installations (cycle ${n(v[0])})`])
          break
        default:
          if (decisions.has(e.name)) {
            const seq = e.name === 'Resumed' ? (voted?.sequence ?? 0n) : n(v[0])
            if (voted) voted.decided = { round: c.round, txid: c.txid }
            const about = e.name === 'ReleaseApproved' ? { target: h(v[1]), manifest: h(v[2]) } : voted
            if (e.name === 'ReleaseApproved')
              model.approvals.set(h(v[1]), {
                round: c.round,
                txid: c.txid,
                sequence: seq,
                manifest: h(v[2]),
                ...(flagsOf(v[3]) !== undefined && { flags: flagsOf(v[3]) }),
              })
            if (e.name === 'ReleaseRemoved') model.approvals.delete(h(v[1]))
            item(
              c,
              'decision',
              ['Decided: ', ...(voted?.parts ?? [e.name]), ` · sequence ${seq} → ${seq + 1n}`],
              e.name === 'ReleaseRemoved' ? { target: h(v[1]), manifest: voted?.manifest } : about,
            )
          }
      }
    }
  }
  model.items.reverse()
  return model
}
