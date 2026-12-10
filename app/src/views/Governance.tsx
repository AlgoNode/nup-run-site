// Governance, public part: who governs and the gate's current settings, read live from algod.
// P2 adds releases, holds, attestations, open proposals with tallies and history.
import { useEffect, useState } from 'react'
import { type AppParams, application, hex, short, status } from '../chain'
import { cfg } from '../config'
import { decodeGlobal, detectProgram, type GateState, guardian, num, type Program } from '../contract'
import { useSession } from '../session'

interface Read {
  round: number
  params: AppParams
  program: Program
  state: GateState
}

function useGate(): { read: Read | null; error: string | null } {
  const [read, setRead] = useState<Read | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const load = async () => {
      try {
        const [s, app] = await Promise.all([status(), application(cfg.appId)])
        const program = await detectProgram(app.params)
        if (live) setRead({ round: s['last-round'], params: app.params, program, state: decodeGlobal(app.params) })
        if (live) setError(null)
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
  }, [])
  return { read, error }
}

const ago = (rounds: bigint) => {
  const s = Number(rounds) * 2.8
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`
  if (s < 172_800) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86_400)} d ago`
}

export default function Governance() {
  const { read, error } = useGate()
  const { address } = useSession()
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
  return (
    <div className="view">
      <div className="view-head">
        <h1>Governance</h1>
        <p>
          {cfg.label} · gate <code>{cfg.appId}</code> · round {round.toLocaleString('en')}
        </p>
      </div>
      {program.kind !== 'current' && (
        <p className="notice">
          {program.kind === 'older'
            ? `This gate runs the ${program.name} program. This page drives NodeUp ${cfg.updater}'s program, so it shows the gate read-only.`
            : `This gate runs a program that NodeUp ${cfg.updater} does not pin (sha256 ${program.hash.slice(0, 16)}…). Read-only.`}
        </p>
      )}
      <section className="stats" aria-label="Status">
        <div className="stat">
          <span className="k">Installations</span>
          <span className="v">
            <span className={paused ? 'led paused' : 'led'} aria-hidden="true" />
            {paused ? 'Paused' : 'Open'}
          </span>
          <span className="d">Cycle {String(num(state, 'cycle') ?? '?')}</span>
        </div>
        <div className="stat">
          <span className="k">Governance sequence</span>
          <span className="v">{String(num(state, 'sequence') ?? '?')}</span>
          <span className="d">Every ballot carries this number</span>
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
            Releases approved: {String(num(state, 'releases') ?? '?')} of 64
            {hold !== null && ` · hold ${hold.toLocaleString('en')} rounds`}
          </span>
        </div>
      </section>
      <section className="panel">
        <h2>Who governs</h2>
        <p className="hint">
          {seats} admin seats; {majority} matching approvals decide. The guardian, or any single admin, can pause new
          installations.
        </p>
        <div className="table-box">
          <table>
            <thead>
              <tr>
                <th>Seat</th>
                <th>Address</th>
                {state.seen && <th>Last active</th>}
                <th>Ballot</th>
              </tr>
            </thead>
            <tbody>
              {state.seats.map((a, i) => {
                const seen = state.seen?.[i]
                const ballot = state.ballots[i]
                return (
                  <tr key={a}>
                    <td>{i}</td>
                    <td>
                      <code title={a}>{short(a, 10)}</code> {a === g && <span className="badge">guardian</span>}{' '}
                      {a === cfg.creator && <span className="badge">creator</span>}{' '}
                      {a === address && <span className="badge badge-accent">you</span>}
                    </td>
                    {state.seen && <td>{seen ? ago(BigInt(round) - seen) : 'never'}</td>}
                    <td className="hint">
                      {ballot ? (
                        <code>
                          {ballot[0] === 0x2d && ballot.length === 33 ? 'reject ' : ''}
                          {hex(ballot.length === 33 ? ballot.slice(1) : ballot).slice(0, 12)}…
                        </code>
                      ) : (
                        'none'
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {g && !state.seats.includes(g) && (
          <p className="hint">
            Guardian: <code>{g}</code>
          </p>
        )}
        {state.autoAttesters.length > 0 && (
          <p className="hint">
            Automated attesters ({state.autoAttesters.length} of 5):{' '}
            {state.autoAttesters.map((a) => (
              <code key={a} title={a}>
                {short(a)}{' '}
              </code>
            ))}
          </p>
        )}
      </section>
    </div>
  )
}
