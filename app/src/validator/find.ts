// Find a node from what the chain holds: its grants in the delegation registry, its permit and receipt on the gate,
// the calendar and the approved releases. A native node is the set of owners whose grants share one scope and one
// delegate B; the set is accepted only when the scope recomputed from its sorted members matches (the CLI binds the
// same scope from the node's local participation keys, lib/delegation.sh). A Réti node comes from the validator's
// record in the Réti registry (owner, pool slots per node).
import { address, b64, equal, hex } from '../chain'
import {
  activeHolds,
  type CalendarHour,
  calendarKey,
  decodeCalendar,
  decodeEarly,
  decodeGlobal,
  decodeHoldTable,
  decodeProposal,
  decodeReleaseBox,
  detectProgram,
  type EarlyState,
  earlyKey,
  earlyState,
  type HoldEntry,
  hasMethod,
  holdKey,
  type Program,
  proposalKey,
  type ReleaseProposal,
  releaseKey,
} from '../contract'
import {
  decodeGrant,
  decodeLevel,
  decodePermit,
  decodeReceipt,
  decodeRetiValidator,
  type Grant,
  type LevelRecord,
  levelKey,
  nativeKey,
  nativeScope,
  type Permit,
  publicKey,
  type Receipt,
  receiptKey,
  registryProgram,
  retiKey,
  retiMembers,
  retiScope,
  retiValidatorKey,
  slotPools,
  sortedMembers,
} from './layout'
import { pool, type Source } from './source'

export interface Gate {
  id: number
  round: number
  /** Latest block timestamp, seconds. */
  time: number
  delegation: number
  /** Réti registry (0: none). */
  reti: number
  consent: Uint8Array
  cycle: bigint
  ordinary: number
  priority: number
  /** Millionths of online stake below which a node is a small validator. */
  threshold: number
  registryPinned: 'current' | 'v0.5.0' | 'unknown'
  /** The gate's program against the release pins: only the current one is driven through this ARC-56. */
  program: Program
  /**
   * Program bytes (approval and clear) above 8,192: a format 5 gate (8,551 + 4) charges these 363 bytes to the box read
   * budget of every group that calls it, shared with the boxes the calls read (GOVERNANCE.md, Program size).
   */
  excess: number
  /** The release's gate program has hold() (new contract): bookings check for running holds. */
  holds: boolean
  /** The gate runs the pinned program with release proposals: nodes read p‖manifest‖flags (lib/ledger.sh). */
  proposals: boolean
  /** Release tiers (format gate): booking modes, the permit's kind byte, early records and levels. */
  tiers: boolean
  /** Automated vouches that open a release early (0: the early path is off) and the attester generation. */
  early: bigint
  attesters: bigint
}

export interface Release {
  target: Uint8Array
  /** The approval transaction id; 32 zero bytes for an early release (no majority approval yet). */
  approvalId: Uint8Array
  manifest: Uint8Array
  /** Release tiers: the approved (or vouched) bundle's flags, and the approved version and platform mask. */
  flags: number | null
  version: string | null
  mask: bigint | null
  /** Not approved by the majority: open early by automated vouches (release tiers). */
  early?: EarlyState
  /** Seats holding this target, from H boxes (new contract only). */
  heldBy: HoldEntry[]
  /** The manifest's release proposal (gates with proposals; null when the box is missing or malformed). */
  proposal?: ReleaseProposal | null
}

export interface Chain {
  gate: Gate
  releases: Release[]
  calendar: CalendarHour[]
  grants: Grant[]
}

export interface Node {
  kind: 'native' | 'reti'
  /** Permit box name on the gate. */
  key: Uint8Array
  scope: Uint8Array
  /** Sorted raw member keys: participation accounts (native) or pool application accounts (Réti). */
  members: Uint8Array[]
  /** Member addresses in the CLI's account-reference order (sorted as text, lib/ledger.sh `jq keys`). */
  accounts: string[]
  /** Online stake per member, aligned with `members`, and the network's online stake. */
  stakes: bigint[]
  online: bigint
  /** One grant per member (native) or the Réti owner's grant, aligned with `members` for native; null when missing. */
  grants: (Grant | null)[]
  delegate: string | null
  /** Native: whether the recomputed scope of the sorted owners matches the grants' scope. */
  scopeOk: boolean
  reti?: {
    validator: bigint
    node: number
    slots: Uint8Array
    owner: string
    manager: string
    pools: bigint[]
    /** Size of the validator's record box (box I/O quota of calls that read it). */
    recordBytes: number
  }
  permit: Permit | null
  receipt: Receipt | null
  /** The automatic level its delegate set (release tiers; null when none). */
  level: LevelRecord | null
}

export async function readGate(src: Source, gateId: number): Promise<Gate> {
  const round = await src.round()
  const [params, time] = await Promise.all([src.app(gateId), src.time(round)])
  const program = await detectProgram(params)
  const s = decodeGlobal(params)
  const n = (k: string) => {
    const v = s.named[k]
    return typeof v === 'bigint' ? v : 0n
  }
  const consent = s.named.consent
  if (!(consent instanceof Uint8Array)) throw new Error(`application ${gateId} has no consent generation; not a gate`)
  const delegation = Number(n('delegationRegistry'))
  const reg = await src.app(delegation)
  const registryPinned = registryProgram(b64(reg['approval-program']), b64(reg['clear-state-program']))
  return {
    id: gateId,
    round,
    time,
    delegation,
    reti: Number(n('registry')),
    consent,
    cycle: n('cycle'),
    ordinary: Number(n('ordinaryLimit')),
    priority: Number(n('priorityLimit')),
    threshold: Number(n('smallThreshold')),
    registryPinned,
    program,
    excess: Math.max(0, b64(params['approval-program']).length + b64(params['clear-state-program']).length - 8192),
    holds: hasMethod('hold'),
    proposals: program.kind === 'current' && hasMethod('proposeRelease'),
    tiers: program.kind === 'current' && hasMethod('setLevel'),
    early: n('early'),
    attesters: n('attesters'),
  }
}

/** Every grant in the delegation registry (box name = grant ID = escrow address D). Consumed markers are skipped. */
export async function readGrants(src: Source, registry: number): Promise<Grant[]> {
  const names = (await src.boxNames(registry)).filter((n) => n.length === 32)
  const values = await pool(names, 8, (n) => src.box(registry, n))
  const out: Grant[] = []
  names.forEach((n, i) => {
    const v = values[i]
    const g = v ? decodeGrant(n, v) : null
    if (g) out.push(g)
  })
  return out
}

export async function readChain(src: Source, gateId: number): Promise<Chain> {
  const gate = await readGate(src, gateId)
  const [names, cal, grants] = await Promise.all([
    src.boxNames(gateId),
    src.box(gateId, calendarKey),
    readGrants(src, gate.delegation),
  ])
  const targets = names.filter((n) => n.length === 33 && n[0] === 0x74).map((n) => n.slice(1))
  const releases = await pool(targets, 8, async (target): Promise<Release | null> => {
    const v = await src.box(gateId, releaseKey(target))
    const r = v && decodeReleaseBox(releaseKey(target), v)
    if (!r) return null
    const table = gate.holds ? await src.box(gateId, holdKey(target)) : null
    const held = table ? activeHolds(decodeHoldTable(table), gate.round) : []
    const release: Release = {
      target,
      approvalId: r.approvalId,
      manifest: r.manifest,
      flags: r.flags,
      version: r.version,
      mask: r.mask,
      heldBy: held,
    }
    if (gate.proposals && r.flags !== null) {
      const p = await src.box(gateId, proposalKey(r.manifest, r.flags))
      release.proposal = p && decodeProposal(proposalKey(r.manifest, r.flags), p)
    }
    return release
  })
  // Early releases (release tiers): an early record with enough vouches of the current attester generation and no
  // majority approval of the binary yet; the booking quotes 32 zero bytes as the approval.
  const approved = new Set(targets.map(hex))
  const earlyTargets = gate.tiers
    ? names.filter((n) => n.length === 33 && n[0] === 0x65 && !approved.has(hex(n.slice(1)))).map((n) => n.slice(1))
    : []
  const early = await pool(earlyTargets, 8, async (target): Promise<Release | null> => {
    const v = await src.box(gateId, earlyKey(target))
    const e = v && decodeEarly(earlyKey(target), v)
    const state = earlyState(e, gate.early, gate.attesters)
    if (!e || state.kind !== 'open') return null
    const p = await src.box(gateId, proposalKey(e.manifest, e.flags))
    return {
      target,
      approvalId: new Uint8Array(32),
      manifest: e.manifest,
      flags: e.flags,
      version: null,
      mask: null,
      early: state,
      heldBy: [],
      proposal: p && decodeProposal(proposalKey(e.manifest, e.flags), p),
    }
  })
  return {
    gate,
    releases: [...releases, ...early].filter((r): r is Release => r !== null),
    calendar: decodeCalendar(cal, gate.time),
    grants,
  }
}

export const live = (g: Grant, round: number) => g.active && g.expiry >= BigInt(round)
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Prefers a live grant, then the latest expiry. */
function best(gs: Grant[], round: number): Grant | null {
  return (
    [...gs].sort((a, b) => Number(live(b, round)) - Number(live(a, round)) || Number(b.expiry - a.expiry))[0] ?? null
  )
}

async function finish(
  src: Source,
  chain: Chain,
  node: Omit<Node, 'permit' | 'receipt' | 'stakes' | 'online' | 'level'>,
): Promise<Node> {
  const g = chain.gate
  const [permitBytes, receiptBytes, levelBytes, online, stakes] = await Promise.all([
    src.box(g.id, node.key),
    src.box(g.id, receiptKey(node.key)),
    g.tiers ? src.box(g.id, levelKey(node.key)) : null,
    src.onlineStake().catch(() => 0n),
    Promise.all(node.members.map((m) => src.stake(address(m)).catch(() => 0n))),
  ])
  return {
    ...node,
    permit: permitBytes ? decodePermit(permitBytes, node.kind === 'reti') : null,
    receipt: receiptBytes ? decodeReceipt(receiptBytes) : null,
    level: levelBytes ? decodeLevel(levelBytes) : null,
    stakes,
    online,
  }
}

/** Native nodes whose grants name `addr` as owner A or delegate B. */
export async function findNative(src: Source, chain: Chain, addr: string): Promise<Node[]> {
  publicKey(addr)
  const { gate, grants } = chain
  const groups = new Map<string, Grant[]>()
  for (const g of grants) {
    const k = `${hex(g.scope)}/${g.delegate}`
    groups.set(k, [...(groups.get(k) ?? []), g])
  }
  const out: Node[] = []
  for (const gs of groups.values()) {
    if (!gs.some((g) => g.owner === addr || g.delegate === addr)) continue
    const owners = [...new Set(gs.map((g) => g.owner))]
    const members = sortedMembers(owners.map(publicKey))
    const scope = gs[0]?.scope ?? new Uint8Array(32)
    const scopeOk = equal(nativeScope(gate.id, members), scope)
    if (!scopeOk && !owners.includes(addr)) continue
    out.push(
      await finish(src, chain, {
        kind: 'native',
        key: nativeKey(members),
        scope,
        members,
        accounts: [...owners].sort(byText),
        grants: members.map((m) =>
          best(
            gs.filter((g) => g.owner === address(m)),
            gate.round,
          ),
        ),
        delegate: gs[0]?.delegate ?? null,
        scopeOk,
      }),
    )
  }
  // Verified member sets first; a mismatched one is still shown (a stale or Réti-scoped grant of this owner).
  return out.sort((a, b) => Number(b.scopeOk) - Number(a.scopeOk))
}

/** The nodes of a Réti validator that have pools assigned, each with the owner's grants for its scope. */
export async function findReti(src: Source, chain: Chain, validator: bigint): Promise<Node[]> {
  const { gate, grants } = chain
  if (!gate.reti) throw new Error('this gate has no Réti registry')
  const rec = await src.box(gate.reti, retiValidatorKey(validator))
  const v = rec ? decodeRetiValidator(rec, validator) : null
  if (!v) throw new Error(`Réti validator ${validator} not found in registry ${gate.reti}`)
  const out: Node[] = []
  for (let node = 1; node <= 8; node++) {
    const slots = v.nodes[node - 1] as Uint8Array
    const pools = slotPools(slots)
    if (pools.every((p) => p === 0n)) continue
    const members = retiMembers(slots)
    const scope = retiScope(gate.id, validator, node, slots)
    const mine = grants.filter((g) => g.owner === v.owner && equal(g.scope, scope))
    const delegates = [...new Set(mine.map((g) => g.delegate))]
    for (const delegate of delegates.length ? delegates : [null]) {
      out.push(
        await finish(src, chain, {
          kind: 'reti',
          key: retiKey(validator, node),
          scope,
          members,
          accounts: members.map(address).sort(byText),
          grants: [
            best(
              mine.filter((g) => g.delegate === delegate),
              gate.round,
            ),
          ],
          delegate,
          scopeOk: true,
          reti: {
            validator,
            node,
            slots,
            owner: v.owner,
            manager: v.manager,
            pools,
            recordBytes: (rec as Uint8Array).length,
          },
        }),
      )
    }
  }
  return out
}

export async function findNodes(src: Source, chain: Chain, query: string): Promise<Node[]> {
  const q = query.trim()
  if (/^[0-9]{1,15}$/.test(q)) return findReti(src, chain, BigInt(q))
  return findNative(src, chain, q.toUpperCase())
}

/** Small validator: the node's online share is below the gate's threshold (weight() compares unrounded). */
export function isSmall(node: Node, gate: Gate): boolean | null {
  if (node.online === 0n) return null
  const total = node.stakes.reduce((a, b) => a + b, 0n)
  return total * 1_000_000n < node.online * BigInt(gate.threshold)
}

/** "round N (about 24 Dec 2027)", at 2.8 seconds a round. */
export function roundText(round: number | bigint, now: number): string {
  const at = new Date(Date.now() + (Number(round) - now) * 2800)
  const day = at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  return `round ${round.toLocaleString('en')} (about ${day})`
}

export const shareText = (stake: bigint, online: bigint): string =>
  online === 0n ? '?' : `${(Number((stake * 1_000_000n) / online) / 10_000).toFixed(2)}%`
