// Governance read panels below "Who governs": open proposals with their tally, approved releases and history.
// Presentational only: the data comes from the boxes (REST) and the lazily loaded history chunk.
import { type ReactNode, useState } from 'react'
import { hex, short } from '../chain'
import { cfg } from '../config'
import type { Ballot, HoldEntry, ReleaseBox } from '../contract'
import type { GateBoxes } from './boxes'
import type { Attestation, Part, Proposal } from './history'
import type { HistoryState } from './live'
import type { ManifestRead } from './manifest'
import { ballotStatus, openProposals, tally, verdictName } from './tally'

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

/** Labels for release digests: "4.4.1" from the manifest when it was read, else the digest. */
export type Labels = Map<string, ManifestRead>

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
      <code key={i} title={p.addr}>
        {short(p.addr)}
      </code>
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
  if (!list.length) return <span className="hint">no attestations</span>
  return (
    <span className="attests">
      {list.map((a) => (
        <span key={a.txid} className={a.verdict === 2 ? 'badge badge-warn' : 'badge'} title={`report ${a.report}`}>
          {verdictName(a.verdict)} · {short(a.by, 5)}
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
  boxes: GateBoxes | null
  history: HistoryState | null
  labels: Labels
  onScan: (from: number, to: number) => void
}

const seatOf = (seats: string[], addr: string) => {
  const i = seats.indexOf(addr)
  return i < 0 ? short(addr) : `seat ${i}`
}

function holdsOn(boxes: GateBoxes | null, target: string | undefined, round: number): HoldEntry[] {
  if (!boxes || !target) return []
  return (boxes.holds.get(target) ?? []).filter((h) => h.until > BigInt(round))
}

function ProposalRow({ p, props }: { p: Proposal; props: PanelsProps }) {
  const { seats, ballots, round, boxes, labels, history } = props
  const release = p.method === 'approveRelease'
  const holds = release ? holdsOn(boxes, p.target, round) : []
  const t = tally(ballots, p.ballot, holds)
  const attests = history?.model?.attestations.filter((a) => a.target === p.target) ?? []
  const m = p.manifest ? labels.get(p.manifest) : undefined
  return (
    <div className="proposal">
      <div className="proposal-head">
        <strong>
          <Parts parts={p.parts} labels={labels} />
        </strong>
        {release && m?.state === 'ok' && <span className="hint"> · {m.platforms.join(', ')}</span>}
      </div>
      {release && p.target && p.manifest && (
        <p className="hint">
          target <code title={p.target}>{p.target.slice(0, 8)}…</code> · manifest{' '}
          <code title={p.manifest}>{p.manifest.slice(0, 8)}…</code> ({manifestNote(m)}) · ballot{' '}
          <code title={p.ballot}>{p.ballot.slice(0, 8)}…</code>
        </p>
      )}
      <p className="tally">
        {t.approvals.length} approve{release && ` · ${t.rejects.length} reject`} · needs {t.needed} of {seats.length}
        {t.holds.map((h) => (
          <span key={h.address} className="bad">
            {' '}
            · on hold by {seatOf(seats, h.address)} until round {h.until.toLocaleString('en')} (
            {duration(h.until - BigInt(round))})
          </span>
        ))}
      </p>
      {release && seats.length < 5 && t.rejects.length > 0 && (
        <p className="hint">With {seats.length} seats a reject does not raise the threshold.</p>
      )}
      {release && <Attestations list={attests} />}
    </div>
  )
}

export function OpenProposals(props: PanelsProps) {
  const { ballots, sequence, history, round, boxes, labels, seats } = props
  const proposals = history?.model?.proposals ?? new Map<string, Proposal>()
  const open = openProposals(proposals, sequence)
  const known = new Set(open.map((p) => p.target).filter(Boolean))
  // Holds on releases nobody has voted on yet still block their approval.
  const holdOnly = [...(boxes?.holds.keys() ?? [])].filter((t) => !known.has(t) && holdsOn(boxes, t, round).length > 0)
  const stale: ReactNode[] = []
  const unknown = new Map<string, number[]>()
  ballots.forEach((b, seat) => {
    const s = ballotStatus(b, proposals, sequence)
    if (s.kind === 'stale')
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
  const empty = !open.length && !holdOnly.length && !stale.length && !unknown.size
  return (
    <section className="panel">
      <h2>Open proposals</h2>
      <p className="hint">
        Ballots at sequence {String(sequence)}. A decision needs more than half the seats
        {seats.length >= 5 ? ', plus one approval for each reject' : ''}.
      </p>
      {empty && <p className="hint">{history?.model ? 'No open proposals.' : 'Reading history…'}</p>}
      {open.map((p) => (
        <ProposalRow key={p.ballot} p={p} props={props} />
      ))}
      {holdOnly.map((t) => (
        <div className="proposal" key={t}>
          <strong>
            Release <TargetLabel target={t} labels={labels} />
          </strong>
          <p className="tally bad">
            {holdsOn(boxes, t, round).map((h) => (
              <span key={h.address}>
                on hold by {seatOf(seats, h.address)} until round {h.until.toLocaleString('en')} (
                {duration(h.until - BigInt(round))}){' '}
              </span>
            ))}
          </p>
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

function ReleaseRow({ r, props }: { r: ReleaseBox; props: PanelsProps }) {
  const target = hex(r.target)
  const manifest = hex(r.manifest)
  const m = props.labels.get(manifest)
  const approval = props.history?.model?.approvals.get(target)
  const attests = props.history?.model?.attestations.filter((a) => a.target === target) ?? []
  return (
    <tr>
      <td>{m?.state === 'ok' ? m.version : <span className="hint">—</span>}</td>
      <td>
        {m?.state === 'ok' ? (
          m.platforms.join(', ')
        ) : (
          <span title={manifestNote(m)}>
            manifest <code title={manifest}>{manifest.slice(0, 8)}…</code>
          </span>
        )}
      </td>
      <td>
        <code title={target}>{target.slice(0, 8)}…</code>
      </td>
      <td>
        {approval ? `round ${approval.round.toLocaleString('en')} ` : ''}
        <Tx id={r.approvalTx} />
      </td>
      <td>
        <Attestations list={attests} />
      </td>
    </tr>
  )
}

export function ApprovedReleases(props: PanelsProps) {
  const releases = props.boxes?.releases ?? []
  return (
    <section className="panel">
      <h2>Approved releases</h2>
      {!props.boxes && <p className="hint">Reading release boxes…</p>}
      {props.boxes && !releases.length && <p className="hint">No approved releases.</p>}
      {releases.length > 0 && (
        <div className="table-box">
          <table>
            <thead>
              <tr>
                <th>Version</th>
                <th>Platforms</th>
                <th>algod SHA-256</th>
                <th>Approved</th>
                <th>Attestations</th>
              </tr>
            </thead>
            <tbody>
              {releases.map((r) => (
                <ReleaseRow key={hex(r.target)} r={r} props={props} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export function History({ history, labels, round, onScan }: PanelsProps) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const model = history?.model
  const head = history?.head ?? 0
  return (
    <section className="panel">
      <h2>History</h2>
      <p className="hint">
        {history?.source
          ? `From ${history.source === 'time travel' ? 'time travel (/versions and blocks)' : `the indexer (${cfg.indexer})`}; new blocks scanned up to round ${head.toLocaleString('en')}.`
          : 'Reading history…'}
        {model && model.unknown > 0 && ` ${model.unknown} calls by methods this release does not describe are hidden.`}
      </p>
      {history?.error && <p className="notice">History: {history.error}</p>}
      {model && !model.items.length && <p className="hint">No governance events yet.</p>}
      {model && model.items.length > 0 && (
        <ol className="history">
          {model.items.map((it, i) => (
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
      )}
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
