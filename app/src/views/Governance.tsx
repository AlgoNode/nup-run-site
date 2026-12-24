// Governance, public part: status, who governs, releases grouped by version (proposals, votes and tally, approvals,
// attestations), other open proposals and the rest of the history.
// State and boxes are plain REST reads; history (algosdk, msgpack blocks) loads in its own chunk after the status
// renders.
import { Dialog } from '@base-ui/react/dialog'
import { lazy, type ReactNode, type RefObject, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { type AppParams, application, hex, status } from '../chain'
import { cfg } from '../config'
import {
  type Ballot,
  ballot,
  decodeGlobal,
  detectProgram,
  type GateState,
  guardian,
  hasMethod,
  num,
  type Program,
} from '../contract'
import { type GateBoxes, readBoxes } from '../read/boxes'
import type { HistoryState, LiveHistory } from '../read/live'
import { type Labels, readManifest } from '../read/manifest'
import { Addr } from '../read/names'
import {
  duration,
  History,
  OpenProposals,
  type PanelsProps,
  Parts,
  TargetLabel,
  UpgradePanel,
  Versions,
} from '../read/Panels'
import { ballotStatus } from '../read/tally'
import { byVersion } from '../read/versions'
import { useSession } from '../session'
import { Act } from '../ui/Guide'

const GovGuide = lazy(() => import('../gov/GovGuide'))

interface Read {
  round: number
  params: AppParams
  program: Program
  state: GateState
}

/** `seen` counts the release proposals the history has read: an automated attester's proposeRelease writes a box but
 * no global state, so a new one also triggers a box read. */
function useGate(seen: RefObject<number>): { read: Read | null; boxes: GateBoxes | null; error: string | null } {
  const [read, setRead] = useState<Read | null>(null)
  const [boxes, setBoxes] = useState<GateBoxes | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    let last = ''
    const load = async () => {
      try {
        const [s, app] = await Promise.all([status(), application(cfg.appId)])
        const program = await detectProgram(app.params)
        if (!live) return
        setRead({ round: s['last-round'], params: app.params, program, state: decodeGlobal(app.params) })
        setError(null)
        // Every box change (approval, removal, hold, booking) also writes global state: re-read boxes only then.
        const fingerprint = `${seen.current}:${JSON.stringify(app.params['global-state'] ?? [])}`
        if (fingerprint === last) return
        const b = await readBoxes(cfg.appId)
        if (live) setBoxes(b)
        last = fingerprint
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e))
      }
    }
    void load()
    const t = setInterval(load, 15_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [seen])
  return { read, boxes, error }
}

/** Loads the history chunk once the first state read has rendered, then keeps it current while the view is open. */
function useHistory(openedAt: number | null): { history: HistoryState | null; scan: (f: number, t: number) => void } {
  const [history, setHistory] = useState<HistoryState | null>(null)
  const [live, setLive] = useState<LiveHistory | null>(null)
  useEffect(() => {
    if (openedAt === null) return
    let h: LiveHistory | null = null
    let gone = false
    void import('../read/live').then((m) => {
      if (gone) return
      h = new m.LiveHistory(setHistory)
      setLive(h)
      void h.start(openedAt)
    })
    return () => {
      gone = true
      h?.stop()
    }
  }, [openedAt])
  return { history, scan: (f, t) => void live?.scanRange(f, t) }
}

/** Manifests for every (target, manifest) pair the view shows, hash-checked; keyed by both digests. */
function useManifests(pairs: [string, string][]): Labels {
  const [labels, setLabels] = useState<Labels>(new Map())
  const key = pairs.map((p) => p.join(':')).join(',')
  // biome-ignore lint/correctness/useExhaustiveDependencies: key captures pairs
  useEffect(() => {
    let live = true
    void Promise.all(pairs.map(async ([t, m]) => [t, m, await readManifest(m, t)] as const)).then((rows) => {
      if (!live) return
      const out: Labels = new Map()
      for (const [t, m, read] of rows) {
        out.set(m, read)
        out.set(t, read)
      }
      setLabels(out)
    })
    return () => {
      live = false
    }
  }, [key])
  return labels
}

const ago = (rounds: bigint) => (rounds <= 0n ? 'this round' : `${duration(rounds)} ago`)
/** A seat that has not acted for the longest hold length (216,000 rounds, about a week) is flagged quiet. */
const QUIET = 216_000n

/** A seat's hold or ballot in words, and whether it still counts; null when the seat has neither. */
function ballotText(props: {
  b: Ballot | null
  addr: string
  state: GateState
  round: number
  history: HistoryState | null
  labels: Labels
}): { text: ReactNode; counts: boolean } | null {
  const { b, addr, state, round, history, labels } = props
  const hold = state.holds.get(addr)
  if (hold && hold.until > BigInt(round)) {
    const left = hold.until - BigInt(round)
    const text = (
      <>
        Hold <TargetLabel target={hex(hold.target)} labels={labels} /> · {left.toLocaleString('en')} rounds left (about{' '}
        {duration(left)})
      </>
    )
    return { text, counts: true }
  }
  const s = ballotStatus(b, history?.model?.proposals ?? new Map(), num(state, 'sequence') ?? 0n)
  if (s.kind === 'none') return null
  if (s.kind === 'unknown') {
    const text = (
      <>
        {s.ballot.kind === 'reject' ? 'Reject ' : 'Ballot '}
        <code title={s.ballot.hash}>{s.ballot.hash.slice(0, 12)}…</code>
      </>
    )
    return { text, counts: false }
  }
  const text = (
    <>
      {s.proposal.method === 'approveRelease' && s.proposal.target ? (
        <>
          {s.reject ? 'Reject ' : 'Approve '}
          <TargetLabel target={s.proposal.target} labels={labels} />
        </>
      ) : (
        <>
          Vote: <Parts parts={s.proposal.parts} labels={labels} />
        </>
      )}
      {s.kind === 'stale' && ` · stale (sequence ${s.proposal.sequence})`}
    </>
  )
  return { text, counts: s.kind !== 'stale' }
}

/** The ballot in the table; on a phone a button that opens it in a dialog. */
export function BallotCell({ seat, ...props }: { seat: number } & Parameters<typeof ballotText>[0]) {
  const ballot = ballotText(props)
  if (!ballot) return <td className="hint">No vote</td>
  return (
    <td className={ballot.counts ? undefined : 'hint'}>
      <div className="wide-only">{ballot.text}</div>
      <div className="narrow-only">
        <Dialog.Root>
          <Dialog.Trigger className="btn" aria-label={`View the ballot of seat ${seat}`}>
            View
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Backdrop className="dialog-backdrop" />
            <Dialog.Popup className="dialog">
              <Dialog.Title>Ballot of seat {seat}</Dialog.Title>
              <Dialog.Description className="hint">
                <Addr a={props.addr} n={10} />
              </Dialog.Description>
              <div className="ballot">{ballot.text}</div>
              <Dialog.Close className="btn">Close</Dialog.Close>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    </td>
  )
}

export default function Governance() {
  const proposed = useRef(0)
  const { read, boxes, error } = useGate(proposed)
  const { address } = useSession()
  const [openedAt, setOpenedAt] = useState<number | null>(null)
  const [guide, setGuide] = useState(false)
  // The browser's Back button leaves the guide, not the page.
  useEffect(() => {
    const leave = () => setGuide(false)
    addEventListener('popstate', leave)
    return () => removeEventListener('popstate', leave)
  }, [])
  if (read && openedAt === null) setOpenedAt(read.round)
  const { history, scan } = useHistory(openedAt)
  const model = history?.model
  proposed.current = model?.released.size ?? 0
  const sequence = read ? (num(read.state, 'sequence') ?? 0n) : 0n

  const pairs = useMemo(() => {
    const out = new Map<string, string>()
    for (const r of boxes?.releases ?? []) out.set(hex(r.target), hex(r.manifest))
    for (const p of boxes?.proposals ?? []) for (const t of p.digests) out.set(hex(t), hex(p.manifest))
    for (const p of model?.released.values() ?? []) for (const t of p.digests) out.set(t, p.manifest)
    for (const p of model?.proposals.values() ?? []) if (p.target && p.manifest) out.set(p.target, p.manifest)
    for (const a of model?.attestations ?? []) if (!out.has(a.target)) out.set(a.target, a.manifest)
    return [...out]
  }, [boxes, model])
  const labels = useManifests(pairs)

  if (error && !read)
    return (
      <p className="notice">
        Could not read the gate from {cfg.algod}: {error}
      </p>
    )
  if (!read) return <p className="hint">Reading gate {cfg.appId}…</p>
  const { state, program, round } = read
  const seats = state.seats.length
  const majority = Math.floor(seats / 2) + 1
  const paused = (num(state, 'cycle') ?? 0n) % 2n === 1n
  const g = guardian(state)
  const threshold = num(state, 'smallThreshold')
  const hold = num(state, 'holdRounds')
  const consent = state.named.consent
  const ballots = state.ballots.map(ballot)
  // Calendar rows count booked stake in millionths; 100,000 fills an hour.
  const peak = boxes?.calendar?.reduce((m, h) => Math.max(m, h.reserved), 0) ?? 0
  // Release tiers: the gate has an early threshold and an attester generation (programs before have neither).
  const tiers = program.kind === 'current' && hasMethod('setLevel')
  const earlyThreshold = num(state, 'early')
  const attesters = num(state, 'attesters')
  const early = tiers && earlyThreshold !== null && attesters !== null
  const grouped = byVersion(model ?? null, boxes, labels, {
    ballots,
    sequence,
    round,
    ...(early && { early: { threshold: earlyThreshold, generation: attesters } }),
  })
  if (guide)
    return (
      <Suspense fallback={<p className="hint">Loading…</p>}>
        <GovGuide
          state={state}
          boxes={boxes}
          round={round}
          onClose={() => {
            setGuide(false)
            scrollTo({ top: 0 })
          }}
        />
      </Suspense>
    )
  const panels: PanelsProps = { seats: state.seats, ballots, sequence, round, history, labels, grouped, onScan: scan }
  return (
    <div className="view">
      <div className="view-head">
        <h1>Governance</h1>
        <p>
          {cfg.label} · gate <code>{cfg.appId}</code> · read at round {round.toLocaleString('en')} from{' '}
          {new URL(cfg.algod).host}
          {history?.source && ` · history from ${history.source}`}
        </p>
      </div>
      {program.kind !== 'current' && (
        <p className="notice">
          {program.kind === 'older'
            ? `This gate runs the ${program.name} program. This page drives NodeUp ${cfg.updater}'s program, so it shows the gate read-only.`
            : `This gate runs a program that NodeUp ${cfg.updater} does not pin (sha256 ${program.hash.slice(0, 16)}…). Read-only.`}
        </p>
      )}
      {program.kind === 'current' && hasMethod('checkIn') && (
        <section className="panel acts">
          <h2>Are you a governor?</h2>
          <Act
            primary
            label="Start the governor guide"
            note="Check in, vote, ask for more time or stop installations. It explains each step, then you sign in Pera or Lute, or with goal on your own computer."
            onClick={() => {
              window.history.pushState(null, '', location.hash)
              setGuide(true)
            }}
          />
          <p className="hint">Attester keys and all other decisions stay with goal: never connect them here.</p>
        </section>
      )}
      <section className="stats" aria-label="Status">
        <div className="stat">
          <span className="k">Installations</span>
          <span className="v">
            <span className={paused ? 'led paused' : 'led'} aria-hidden="true" />
            {paused ? 'Paused' : 'Open'}
          </span>
          <span className="d">
            Cycle {String(num(state, 'cycle') ?? '?')}
            {consent instanceof Uint8Array && ` · consent ${hex(consent).slice(0, 8)}…`}
          </span>
        </div>
        <div className="stat">
          <span className="k">Governance sequence</span>
          <span className="v">{String(sequence)}</span>
          <span className="d">Ballots must carry this number</span>
        </div>
        <div className="stat">
          <span className="k">Small-validator policy</span>
          <span className="v">
            {String(num(state, 'ordinaryLimit') ?? '?')} / {String(num(state, 'priorityLimit') ?? '?')} per hour
          </span>
          <span className="d">
            Below {threshold === null ? '?' : (Number(threshold) / 10_000).toFixed(4)}% of online stake
          </span>
        </div>
        <div className="stat">
          <span className="k">Growth reserve</span>
          <span className="v">{Number(num(state, 'growthReserveBps') ?? 0n) / 100}%</span>
          <span className="d">
            {hold !== null && `Hold length ${hold.toLocaleString('en')} rounds · `}
            releases {String(num(state, 'releases') ?? '?')} of 64
          </span>
        </div>
        {boxes?.calendar && (
          <div className="stat">
            <span className="k">Upgrade calendar</span>
            <span className="v">{(peak / 1000).toFixed(1)}% peak hour</span>
            <span className="d">
              Booked in the next 24 h · {boxes.calendar.reduce((n, h) => n + h.starts, 0)} small-validator starts
            </span>
          </div>
        )}
      </section>
      <section className="panel">
        <h2>Who governs</h2>
        <p className="hint">
          {seats} admin seats; {majority} matching approvals decide
          {seats >= 5 && hasMethod('reject') ? ', one more for each reject' : ''}. The guardian, or any single admin,
          can pause new installations.
        </p>
        <div className="table-box seats">
          <table>
            <thead>
              <tr>
                <th>Seat</th>
                <th>Address</th>
                {state.seen && <th>Last active</th>}
                <th>Ballot at sequence {String(sequence)}</th>
              </tr>
            </thead>
            <tbody>
              {state.seats.map((a, i) => {
                const seen = state.seen?.[i]
                const idle = seen ? BigInt(round) - seen : null
                return (
                  <tr key={a}>
                    <td>{i}</td>
                    <td className="seat-addr">
                      <Addr a={a} n={10} /> {a === g && <span className="badge">guardian</span>}{' '}
                      {a === cfg.creator && <span className="badge">creator</span>}{' '}
                      {a === address && <span className="badge badge-accent">you</span>}
                    </td>
                    {state.seen && (
                      <td title={seen ? `round ${seen.toLocaleString('en')}` : undefined}>
                        {idle === null ? 'never' : ago(idle)}
                        {idle !== null && idle >= QUIET && <span className="bad"> · quiet</span>}
                      </td>
                    )}
                    <BallotCell
                      seat={i}
                      b={ballots[i] ?? null}
                      addr={a}
                      state={state}
                      round={round}
                      history={history}
                      labels={labels}
                    />
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {g && !state.seats.includes(g) && (
          <p className="hint">
            Guardian: <Addr a={g} full />
          </p>
        )}
        {state.autoAttesters.length > 0 && (
          <p className="hint">
            Automated attesters ({state.autoAttesters.length} of 5 slots):{' '}
            {state.autoAttesters.map((a) => (
              <span key={a}>
                <Addr a={a} /> <span className="badge">automated</span>{' '}
              </span>
            ))}
          </p>
        )}
        {early && (
          <p className="hint">
            {earlyThreshold === 0n
              ? 'Early releases are off: no automated vouch opens a release before the majority approves it.'
              : `Early releases: ${earlyThreshold} automated vouch${earlyThreshold === 1n ? '' : 'es'} of attester set ${attesters} open a proposed release (not binary-only) for bookings by hand before any majority vote.`}
          </p>
        )}
      </section>
      <Versions {...panels} />
      <OpenProposals {...panels} />
      {tiers && (
        <UpgradePanel
          upgrades={state.upgrades}
          wait={num(state, 'wait')}
          epoch={num(state, 'epoch')}
          renounced={num(state, 'renounced') === 1n}
          format={num(state, 'format')}
          now={Date.now() / 1000}
        />
      )}
      <History {...panels} />
    </div>
  )
}
