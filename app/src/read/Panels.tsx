// Governance read panels below "Who governs": releases grouped by version (proposals, digests with their vote state,
// attestations, history lines), other open matters, and the rest of the history. Presentational only: the data comes
// from the boxes (REST), the lazily loaded history chunk and read/versions.ts.
import { type ReactNode, useState } from 'react'
import { hex } from '../chain'
import { cfg } from '../config'
import {
  type Ballot,
  BINARY_ONLY,
  bundleId,
  type EarlyState,
  flagNames,
  type HoldEntry,
  type PendingUpgrade,
  upgradeTargets,
  upgradeWindow,
} from '../contract'
import type { Attestation, HistoryItem, Part, Proposal } from './history'
import type { HistoryState } from './live'
import type { Labels, ManifestRead } from './manifest'
import { Addr } from './names'
import { ballotStatus, openProposals, type Tally, tally, verdictName } from './tally'
import type { ByVersion, DigestRow, ReleaseProposalRow, VersionGroup } from './versions'

export const ROUND_SECONDS = 2.8
const MAX_SCAN = 30_000

export function duration(rounds: number | bigint): string {
  const s = Number(rounds) * ROUND_SECONDS
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`
  if (s < 172_800) return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`
  return `${Math.round(s / 86_400)} d`
}

const explorer = (txid: string) => `https://lora.algokit.io/${cfg.network}/transaction/${txid}`

export function Tx({ id }: { id: string }) {
  return (
    <a className="tx" href={explorer(id)} target="_blank" rel="noreferrer" title={id}>
      tx
    </a>
  )
}

export function TargetLabel({ target, labels }: { target: string; labels: Labels }) {
  const m = labels.get(target)
  if (m?.state === 'ok')
    return (
      <span title={target}>
        {m.version} <code className="hint">{target.slice(0, 4)}…</code>
      </span>
    )
  return <code title={target}>{target.slice(0, 8)}…</code>
}

export function Parts({ parts, labels }: { parts: Part[]; labels: Labels }): ReactNode {
  return parts.map((p, i) =>
    typeof p === 'string' ? (
      p
    ) : 'target' in p ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: parts are static per line
      <TargetLabel key={i} target={p.target} labels={labels} />
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: parts are static per line
      <Addr key={i} a={p.addr} />
    ),
  )
}

function manifestNote(m: ManifestRead | undefined): string {
  if (!m) return 'manifest not read yet'
  if (m.state === 'ok') return 'hash checked against the mirror'
  if (m.state === 'absent') return 'manifest not on the mirror'
  if (m.state === 'mismatch') return 'mirror copy does not match the digest'
  return `manifest unreadable: ${m.message}`
}

function Attestations({ list }: { list: Attestation[] }) {
  return (
    <span className="attests">
      {list.map((a) => (
        <span key={a.txid} className={a.verdict === 2 ? 'badge badge-warn' : 'badge'} title={`report ${a.report}`}>
          {verdictName(a.verdict)} · <Addr a={a.by} n={5} />
          {a.automated ? ' automated' : ' seat'}
        </span>
      ))}
    </span>
  )
}

export interface PanelsProps {
  seats: string[]
  ballots: (Ballot | null)[]
  sequence: bigint
  round: number
  history: HistoryState | null
  labels: Labels
  grouped: ByVersion
  onScan: (from: number, to: number) => void
}

function SeatOf({ seats, addr }: { seats: string[]; addr: string }) {
  const i = seats.indexOf(addr)
  return i < 0 ? <Addr a={addr} /> : `seat ${i}`
}

function Holds({ holds, seats, round }: { holds: HoldEntry[]; seats: string[]; round: number }) {
  return holds.map((h) => (
    <span key={h.holder} className="bad">
      {' '}
      · on hold by <SeatOf seats={seats} addr={h.holder} /> until round {h.until.toLocaleString('en')} (
      {duration(h.until - BigInt(round))})
    </span>
  ))
}

function TallyLine({ t, seats, round, release }: { t: Tally; seats: string[]; round: number; release: boolean }) {
  return (
    <p className="tally">
      {t.approvals.length} approve{release && ` · ${t.rejects.length} reject`} · needs {t.needed} of {seats.length}
      <Holds holds={t.holds} seats={seats} round={round} />
    </p>
  )
}

/** Open matters that are not about a release (those are under their version), and ballots the history can't name. */
export function OpenProposals(props: PanelsProps) {
  const { ballots, sequence, history, round, labels, seats } = props
  const proposals = history?.model?.proposals ?? new Map<string, Proposal>()
  const open = openProposals(proposals, sequence).filter((p) => p.method !== 'approveRelease')
  const stale: ReactNode[] = []
  const unknown = new Map<string, number[]>()
  ballots.forEach((b, seat) => {
    const s = ballotStatus(b, proposals, sequence)
    // Stale release ballots show in "Who governs" and under their version.
    if (s.kind === 'stale' && s.proposal.method !== 'approveRelease')
      stale.push(
        <li key={seats[seat]}>
          <Parts parts={s.proposal.parts} labels={labels} />{' '}
          <span className="hint">
            stale ballot from sequence {String(s.proposal.sequence)}, seat {seat} · no longer counts
          </span>
        </li>,
      )
    if (s.kind === 'unknown' && b) unknown.set(b.hash, [...(unknown.get(b.hash) ?? []), seat])
  })
  const empty = !open.length && !stale.length && !unknown.size
  return (
    <section className="panel">
      <h2>Other open proposals</h2>
      <p className="hint">
        Admins, guardian, policy and release removals. Ballots at sequence {String(sequence)}. A decision needs more
        than half the seats
        {seats.length >= 5 ? ', plus one approval for each reject' : ''}.
      </p>
      {empty && <p className="hint">{history?.model ? 'None open.' : 'Reading history…'}</p>}
      {open.map((p) => (
        <div className="proposal" key={p.ballot}>
          <strong>
            <Parts parts={p.parts} labels={labels} />
          </strong>
          <TallyLine t={tally(ballots, p.ballot)} seats={seats} round={round} release={false} />
        </div>
      ))}
      {[...unknown].map(([hash, seatList]) => (
        <div className="proposal" key={hash}>
          <strong>
            Ballot <code title={hash}>{hash.slice(0, 12)}…</code>
          </strong>
          <p className="hint">
            Seats {seatList.join(', ')}. Not found in the history read so far; scan an older range to name it.
          </p>
        </div>
      ))}
      {stale.length > 0 && <ul className="stale">{stale}</ul>}
    </section>
  )
}

const stateText: Record<DigestRow['state'], string> = {
  approved: 'approved',
  hold: 'on hold',
  open: 'open ballot',
  rejected: 'rejected at this sequence',
  removed: 'removed',
  awaiting: 'awaiting votes',
  lapsed: 'not decided (ballots from earlier sequences)',
}

/** A bundle's release flags as badges; binary-only says what it means. */
export function Flags({ flags }: { flags: number | null | undefined }) {
  if (flags === null || flags === undefined) return null
  const names = flagNames(flags)
  if (!names.length) return <span className="badge">no flags</span>
  return (
    <>
      {names.map((n) => (
        <span key={n} className={n.startsWith('binary-only') ? 'badge badge-warn' : 'badge'}>
          {n}
        </span>
      ))}
    </>
  )
}

const earlyText = (e: EarlyState): string =>
  e.kind === 'blocked'
    ? `early path closed for good${e.binaryOnly ? ' (binary-only)' : ''}`
    : e.kind === 'open'
      ? `open early: ${e.vouches} of ${e.needed} automated vouches`
      : e.kind === 'closed'
        ? `not open early: ${e.vouches} of ${e.needed} vouches${e.reason ? ` (${e.reason})` : ''}`
        : ''

function Digest({ d, props }: { d: DigestRow; props: PanelsProps }) {
  const { labels, seats, round } = props
  const m = labels.get(d.target)
  const badge = d.state === 'approved' ? 'badge badge-accent' : d.state === 'open' ? 'badge' : 'badge badge-warn'
  return (
    <div className="proposal">
      <div>
        <strong>
          {m?.state === 'ok' ? m.platforms.join(', ') : 'algod'} <code title={d.target}>{d.target.slice(0, 12)}…</code>
        </strong>{' '}
        <span className={badge}>{stateText[d.state]}</span> <Flags flags={d.flags} />
      </div>
      {d.early && d.early.kind !== 'none' && <p className="hint">{earlyText(d.early)}</p>}
      <p className="hint">
        {d.manifest && (
          <>
            manifest <code title={d.manifest}>{d.manifest.slice(0, 8)}…</code> ({manifestNote(labels.get(d.manifest))})
          </>
        )}
        {d.ballot && (
          <>
            {d.manifest && ' · '}ballot <code title={d.ballot.ballot}>{d.ballot.ballot.slice(0, 8)}…</code>
          </>
        )}
      </p>
      {d.approval && (
        <p className="tally">
          Approved{d.approval.round ? ` at round ${d.approval.round.toLocaleString('en')}` : ''}{' '}
          {d.approval.txid && <Tx id={d.approval.txid} />}
        </p>
      )}
      {d.tally && <TallyLine t={d.tally} seats={seats} round={round} release />}
      {!d.tally && d.holds.length > 0 && (
        <p className="tally">
          No ballot at this sequence
          <Holds holds={d.holds} seats={seats} round={round} />
        </p>
      )}
      {d.state === 'rejected' && <p className="hint">The rejects leave too few seats to reach a majority.</p>}
      {d.tally && seats.length < 5 && d.tally.rejects.length > 0 && (
        <p className="hint">With {seats.length} seats a reject does not raise the threshold.</p>
      )}
    </div>
  )
}

function ProposedBy({ p }: { p: ReleaseProposalRow }) {
  return (
    <li>
      {p.flags === null ? 'Manifest' : 'Bundle'} <code title={p.manifest}>{p.manifest.slice(0, 8)}…</code>{' '}
      <Flags flags={p.flags} /> {p.replaced && <span className="badge">replaced, not in use</span>} · {p.digests.length}{' '}
      digest
      {p.digests.length === 1 ? '' : 's'} ·{' '}
      {p.by ? (
        <>
          proposed by <Addr a={p.by} /> {p.automated && <span className="badge">automated attester</span>} at round{' '}
          {p.round?.toLocaleString('en')} {p.txid && <Tx id={p.txid} />}
        </>
      ) : (
        <span className="hint">proposer not loaded; scan older rounds to find it</span>
      )}
      {p.flags !== null && p.flags & BINARY_ONLY ? (
        <span className="hint">
          {' '}
          · Algorand's signed binaries, source code delayed: no early installs, validators book it with an
          acknowledgement
        </span>
      ) : null}
    </li>
  )
}

export function Proposals({ list }: { list: ReleaseProposalRow[] }) {
  const rows = (ps: ReleaseProposalRow[]) => (
    <ul className="stale">
      {ps.map((p) => (
        <ProposedBy key={bundleId(p.manifest, p.flags)} p={p} />
      ))}
    </ul>
  )
  const current = list.filter((p) => !p.replaced)
  const replaced = list.filter((p) => p.replaced)
  return (
    <>
      {current.length > 0 && rows(current)}
      {replaced.length > 0 && (
        <details className="replaced">
          <summary>Replaced proposals ({replaced.length})</summary>
          {rows(replaced)}
        </details>
      )}
    </>
  )
}

function Version({ g, props }: { g: VersionGroup; props: PanelsProps }) {
  const approved = g.digests.filter((d) => d.state === 'approved').length
  return (
    <details className="version" open={g.open}>
      <summary>
        <span>{g.version ? `Algorand ${g.version}` : 'Unknown version'}</span>{' '}
        {g.open && <span className="badge badge-accent">voting open</span>}{' '}
        <span className="hint">
          {approved} of {g.digests.length} approved
          {g.source === 'manifest' && ' · version from the manifest (no proposal on chain)'}
        </span>
      </summary>
      <Proposals list={g.proposals} />
      {g.digests.map((d) => (
        <div key={d.target}>
          <Digest d={d} props={props} />
          {g.attestations.some((a) => a.target === d.target) && (
            <Attestations list={g.attestations.filter((a) => a.target === d.target)} />
          )}
        </div>
      ))}
      {g.items.length > 0 && <Lines items={g.items} labels={props.labels} />}
    </details>
  )
}

export function Versions(props: PanelsProps) {
  const { versions } = props.grouped
  return (
    <section className="panel">
      <h2>Releases by version</h2>
      <p className="hint">
        Voting sessions grouped by the Algorand version the gate's release proposal names (gates without proposals: the
        version in the release manifest); open voting first.
      </p>
      {!versions.length && (
        <p className="hint">{props.history?.model ? 'No release has been proposed or voted on.' : 'Reading…'}</p>
      )}
      {versions.map((g) => (
        <Version key={g.version ?? ''} g={g} props={props} />
      ))}
    </section>
  )
}

function Lines({ items, labels }: { items: HistoryItem[]; labels: Labels }) {
  return (
    <ol className="history">
      {items.map((it, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: one call can emit several lines
        <li key={`${it.txid}${i}`} className={`h-${it.kind}`}>
          <span className="h-round">{it.round.toLocaleString('en')}</span>
          <span>
            <Parts parts={it.parts} labels={labels} />
          </span>
          <Tx id={it.txid} />
        </li>
      ))}
    </ol>
  )
}

export function History({ history, labels, round, onScan, grouped }: PanelsProps) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const model = history?.model
  const head = history?.head ?? 0
  return (
    <section className="panel">
      <h2>Other governance history</h2>
      <p className="hint">
        {history?.source
          ? `From ${history.source === 'time travel' ? 'time travel (/versions and blocks)' : `the indexer (${cfg.indexer})`}; new blocks scanned up to round ${head.toLocaleString('en')}.`
          : 'Reading history…'}
        {model && model.unknown > 0 && ` ${model.unknown} calls by methods this release does not describe are hidden.`}
      </p>
      {history?.error && <p className="notice">History: {history.error}</p>}
      {model && !grouped.other.length && <p className="hint">No other governance events yet.</p>}
      {grouped.other.length > 0 && <Lines items={grouped.other} labels={labels} />}
      {history?.source && (
        <form
          className="scan"
          onSubmit={(e) => {
            e.preventDefault()
            const f = Number(from)
            const t = Number(to || round)
            // Time travel reads every block in the range; keep one action to a day or so of blocks.
            if (f > 0 && t >= f) onScan(Math.max(f, t - MAX_SCAN + 1), t)
          }}
        >
          <span className="hint">
            Event-only calls (automated attests, repeat check-ins) before the page opened, up to{' '}
            {MAX_SCAN.toLocaleString('en')} rounds per scan:
          </span>
          <input
            aria-label="From round"
            inputMode="numeric"
            placeholder="from round"
            value={from}
            onChange={(e) => setFrom(e.target.value.replace(/\D/g, ''))}
          />
          <input
            aria-label="To round"
            inputMode="numeric"
            placeholder="to round (now)"
            value={to}
            onChange={(e) => setTo(e.target.value.replace(/\D/g, ''))}
          />
          <button className="btn" type="submit" disabled={!!history.progress}>
            {history.progress ? `Scanning ${history.progress.done} / ${history.progress.total}` : 'Scan range'}
          </button>
        </form>
      )}
    </section>
  )
}

/**
 * Pending upgrade decisions (release-tiers programs): what the majority approved, when it can be carried out and
 * whether a key change since voided it. Hashes are SHA-512/256 over 4,096-byte program pages (contract/upgrade.algo.ts).
 */
export function UpgradePanel(props: {
  upgrades: (PendingUpgrade | null)[]
  wait: bigint | null
  epoch: bigint | null
  renounced: boolean
  format: bigint | null
  now: number
}) {
  const { upgrades, wait, epoch, renounced, format, now } = props
  const pending = upgrades.filter((u): u is PendingUpgrade => u !== null)
  const t = BigInt(Math.floor(now))
  return (
    <section className="panel">
      <h2>Contract upgrades</h2>
      <p className="hint">
        {renounced
          ? 'Upgrades were given up for good: the gate keeps this program.'
          : `A majority approves an upgrade (approveUpgrade); anyone can carry it out ${wait === null ? 'after the wait' : `${duration(Number(wait) / ROUND_SECONDS)} after the deciding vote`}, for 30 days, and only under the keys it was approved with. A cancel vote removes it.`}{' '}
        Interface format {format === null ? '?' : String(format)} · key epoch {epoch === null ? '?' : String(epoch)}.
      </p>
      {!pending.length && <p className="hint">No upgrade is pending.</p>}
      {pending.map((u) => {
        const lapsed = epoch !== null && u.epoch !== epoch
        const state = lapsed
          ? 'void: approved before the keys changed'
          : t < u.ready
            ? `waiting, ready in ${duration(Number(u.ready - t) / ROUND_SECONDS)}`
            : t <= u.ready + upgradeWindow
              ? 'ready: anyone can carry it out'
              : 'lapsed: not carried out within 30 days'
        return (
          <div className="proposal" key={u.target}>
            <strong>
              {u.target === 2 ? 'Renounce upgrades for good' : `Upgrade ${upgradeTargets[u.target] ?? u.target}`}
            </strong>{' '}
            <span className={lapsed ? 'badge badge-warn' : 'badge badge-accent'}>{state}</span>
            {u.target !== 2 && (
              <p className="hint">
                approval program <code title={hex(u.approval)}>{hex(u.approval).slice(0, 12)}…</code> · clear{' '}
                <code title={hex(u.clear)}>{hex(u.clear).slice(0, 12)}…</code> · source commit{' '}
                <code title={hex(u.commit)}>{hex(u.commit).slice(0, 12)}…</code> · format {u.format} · pages {u.pages},{' '}
                {u.uints} integers, {u.slices} byte slices (0 keeps the size)
              </p>
            )}
            <p className="hint">
              Ready {new Date(Number(u.ready) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC · epoch{' '}
              {String(u.epoch)}
            </p>
          </div>
        )
      })}
    </section>
  )
}
