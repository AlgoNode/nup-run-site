// Voting sessions grouped by Algorand version, current and historical. The version is the on-chain one: the release
// proposal box (p ‖ manifest) or its ReleaseProposed event. Gates without proposals (programs before proposeRelease)
// fall back to the version the hash-checked manifest names, marked as such. What the gate holds decides each digest's
// state: approved from the t box, the tally from the seats' current ballots, holds from the H box; history only adds
// who proposed, when, and the lines. Pure: types only from the history chunk.
import { hex } from '../chain'
import {
  activeHolds,
  type Ballot,
  bundleId,
  type EarlyRecord,
  type EarlyState,
  earlyState,
  type HoldEntry,
  newerFirst,
} from '../contract'
import type { GateBoxes } from './boxes'
import type { Attestation, HistoryItem, Model, Proposal } from './history'
import type { Labels } from './manifest'
import { type Tally, tally } from './tally'

/**
 * - open: ballots at the current sequence, majority still reachable
 * - rejected: rejects at the current sequence make the majority unreachable
 * - hold: a running hold refuses approval
 * - awaiting: listed in a release proposal, no ballot at this sequence
 * - lapsed: ballots only at earlier sequences (gates without proposals)
 */
export type DigestState = 'approved' | 'hold' | 'open' | 'rejected' | 'removed' | 'awaiting' | 'lapsed'

export interface DigestRow {
  target: string
  /** The manifest it was proposed or approved with ('' when unknown). */
  manifest: string
  state: DigestState
  /** Running holds on the digest. */
  holds: HoldEntry[]
  /** The approve ballot at the current sequence and its tally. */
  ballot?: Proposal
  tally?: Tally
  /** The approval transaction (t box) and its round (history). */
  approval?: { txid: string; round?: number }
  /** The approved bundle's flags (release-tiers t box), and the flags of the bundle under vote. */
  flags?: number
  /** The early path of a binary not approved yet (release-tiers programs with an early record). */
  early?: EarlyState
}

export interface ReleaseProposalRow {
  manifest: string
  /** The bundle's release flags; null on programs before release tiers. */
  flags: number | null
  digests: string[]
  /** Platform mask per digest (release tiers). */
  masks: bigint[]
  /** From the proposal's event; absent until the history read reaches it. */
  by?: string
  automated?: boolean
  round?: number
  txid?: string
  /** Every binary it lists is approved with the same manifest under other flags, and no current ballot is for it. */
  replaced?: true
}

export interface VersionGroup {
  /** "major.minor.patch"; null for digests no proposal or manifest names. */
  version: string | null
  /** Where the version comes from: the gate's release proposal, or the manifest on the mirror (older gates). */
  source: 'chain' | 'manifest' | null
  /** Voting is open: a ballot, hold or reject at the current sequence, or a proposal not older than the newest
   * approved version still waiting for votes. */
  open: boolean
  proposals: ReleaseProposalRow[]
  digests: DigestRow[]
  attestations: Attestation[]
  items: HistoryItem[]
}

export interface ByVersion {
  versions: VersionGroup[]
  /** Lines that are not about a release: admins, guardian, policy, pause, check-ins, creation. */
  other: HistoryItem[]
}

export interface Seats {
  ballots: (Ballot | null)[]
  sequence: bigint
  round: number
  /** The gate's early threshold and attester generation (release tiers), for the early state of open binaries. */
  early?: { threshold: bigint; generation: bigint }
}

export function byVersion(model: Model | null, boxes: GateBoxes | null, labels: Labels, seats: Seats): ByVersion {
  // Release proposals: the box is the record; the event names the proposer.
  // Bundles are keyed by manifest and flags: the same manifest may be proposed once per flags value.
  const proposals = new Map<string, ReleaseProposalRow & { version: string }>()
  for (const e of model?.released.values() ?? []) {
    const { by, automated, round, txid, manifest, digests, version, flags, masks } = e
    proposals.set(bundleId(manifest, flags), { by, automated, round, txid, manifest, flags, digests, masks, version })
  }
  for (const p of boxes?.proposals ?? []) {
    const manifest = hex(p.manifest)
    const id = bundleId(manifest, p.flags)
    const ev = proposals.get(id)
    proposals.set(id, {
      ...ev,
      manifest,
      flags: p.flags,
      version: p.version,
      digests: p.digests.map(hex),
      masks: p.masks,
    })
  }
  const chain = new Map<string, string>()
  for (const p of proposals.values()) for (const k of [p.manifest, ...p.digests]) chain.set(k, p.version)

  // Every digest the gate or its history mentions, with the manifest it goes with.
  const manifestOf = new Map<string, string>()
  const note = (t: string | undefined, m: string | undefined) => {
    if (t && !manifestOf.get(t)) manifestOf.set(t, m ?? '')
  }
  const approvedBox = new Map((boxes?.releases ?? []).map((r) => [hex(r.target), r]))
  for (const [t, r] of approvedBox) note(t, hex(r.manifest))
  for (const p of proposals.values()) for (const t of p.digests) note(t, p.manifest)
  for (const p of model?.proposals.values() ?? []) note(p.target, p.manifest)
  for (const a of model?.attestations ?? []) note(a.target, a.manifest)
  for (const it of model?.items ?? []) note(it.target, it.manifest)
  for (const t of boxes?.holds.keys() ?? []) if (activeHolds(boxes?.holds.get(t) ?? [], seats.round).length) note(t, '')

  const resolve = (target?: string, manifest?: string): { version: string | null; source: VersionGroup['source'] } => {
    for (const k of [manifest, target, target && manifestOf.get(target)])
      if (k && chain.has(k)) return { version: chain.get(k) as string, source: 'chain' }
    for (const k of [target, manifest, target && manifestOf.get(target)]) {
      const m = k ? labels.get(k) : undefined
      if (m?.state === 'ok') return { version: m.version, source: 'manifest' }
    }
    return { version: null, source: null }
  }
  const groups = new Map<string, VersionGroup>()
  const group = (target?: string, manifest?: string) => {
    const { version, source } = resolve(target, manifest)
    const key = version ?? ''
    let g = groups.get(key)
    if (!g) {
      g = { version, source, open: false, proposals: [], digests: [], attestations: [], items: [] }
      groups.set(key, g)
    }
    if (source === 'chain') g.source = 'chain'
    return g
  }

  // A ballot the history can't name may be for any bundle: while there is one, nothing counts as replaced.
  const known = model?.proposals ?? new Map<string, Proposal>()
  const cast = seats.ballots.flatMap((b) => (b ? [known.get(b.hash)] : []))
  const replaced = (p: ReleaseProposalRow): boolean =>
    p.flags !== null &&
    p.digests.length > 0 &&
    p.digests.every((t) => {
      const r = approvedBox.get(t)
      return r !== undefined && hex(r.manifest) === p.manifest && r.flags !== null && r.flags !== p.flags
    }) &&
    cast.every(
      (b) => b && (b.sequence !== seats.sequence || b.decided || b.manifest !== p.manifest || b.flags !== p.flags),
    )
  for (const { version: _, ...p } of proposals.values())
    group(undefined, p.manifest).proposals.push(replaced(p) ? { ...p, replaced: true } : p)
  const removed = new Set(
    [...(model?.proposals.values() ?? [])]
      .filter((p) => p.method === 'removeRelease' && p.decided)
      .map((p) => p.target),
  )
  const listed = new Set([...proposals.values()].flatMap((p) => p.digests))
  for (const [target, manifest] of manifestOf) {
    const holds = activeHolds(boxes?.holds.get(target) ?? [], seats.round)
    const row: DigestRow = { target, manifest, state: 'lapsed', holds }
    const box = approvedBox.get(target)
    const approval = model?.approvals.get(target)
    const ballot = [...(model?.proposals.values() ?? [])].find(
      (p) => p.method === 'approveRelease' && p.target === target && p.sequence === seats.sequence && !p.decided,
    )
    if (box || (!boxes && approval)) {
      row.state = 'approved'
      row.approval = { txid: box?.approvalTx ?? approval?.txid ?? '', round: approval?.round }
      const f = box ? box.flags : approval?.flags
      if (f !== null && f !== undefined) row.flags = f
    } else if (holds.length) row.state = 'hold'
    if (row.state !== 'approved' && seats.early) {
      const record: EarlyRecord | undefined = boxes?.early.get(target)
      if (record) row.early = earlyState(record, seats.early.threshold, seats.early.generation)
    }
    const t = ballot && tally(seats.ballots, ballot.ballot, holds)
    if (t && t.approvals.length + t.rejects.length > 0) {
      row.ballot = ballot
      row.tally = t
      if (row.state !== 'approved' && ballot.flags !== undefined) row.flags = ballot.flags
      if (row.state === 'lapsed') row.state = t.needed > seats.ballots.length - t.rejects.length ? 'rejected' : 'open'
    }
    if (row.state === 'lapsed' && removed.has(target)) row.state = 'removed'
    else if (row.state === 'lapsed' && listed.has(target)) row.state = 'awaiting'
    group(target, manifest).digests.push(row)
  }
  for (const a of model?.attestations ?? []) group(a.target, a.manifest).attestations.push(a)
  const other: HistoryItem[] = []
  for (const it of model?.items ?? []) {
    if (it.target || it.manifest) group(it.target, it.manifest).items.push(it)
    else other.push(it)
  }

  const versions = [...groups.values()]
  const approved = versions
    .filter((g) => g.version && g.digests.some((d) => d.state === 'approved'))
    .map((g) => g.version as string)
    .sort(newerFirst)[0]
  for (const g of versions) {
    const current = !approved || (g.version !== null && newerFirst(g.version, approved) <= 0)
    g.open = g.digests.some(
      (d) => d.state === 'open' || d.state === 'rejected' || d.state === 'hold' || (d.state === 'awaiting' && current),
    )
  }
  versions.sort((a, b) => {
    if (a.open !== b.open) return a.open ? -1 : 1
    if (!a.version || !b.version) return a.version ? -1 : b.version ? 1 : 0
    return newerFirst(a.version, b.version)
  })
  return { versions, other }
}
