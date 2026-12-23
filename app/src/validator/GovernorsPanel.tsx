// Governors panel (Validator page): every admin seat of the gate with its reverse NFD name, its post-quantum status
// (validator/governors.ts) and its last activity. Read-only; loads on its own, independent of the node search.
import { useEffect, useState } from 'react'
import { short } from '../chain'
import { cfg } from '../config'
import { Addr, useName } from '../read/names'
import { duration } from '../read/Panels'
import { type Governor, liveGovSource, pqLabel, pqTone, readGovernors, SCAN_LIMIT } from './governors'

type State = { round: number; governors: Governor[] } | { error: string } | null

const tone = { good: 'badge badge-ok', warn: 'badge badge-warn', none: 'badge' } as const

function why(g: Governor): string {
  const s = g.signature
  if (!s)
    return g.seen ? `no gate call found in round ${g.seen}` : `no gate call in the last ${SCAN_LIMIT} state changes`
  const by = s.signer ? ` by ${s.signer}` : ''
  return `round ${s.round}: ${s.kind === 'pqsig:f1' ? 'Falcon-1024 (pqsig f1)' : s.kind}${by}${g.authAddr ? ` · auth-addr now ${g.authAddr}` : ''}`
}

/** The name on its own line above a short address; without a name the full address where it fits. */
function GovernorName({ address }: { address: string }) {
  const name = useName(address)
  return (
    <>
      {name && <strong className="nfd">{name}</strong>}
      <code title={address}>
        {name ? (
          short(address, 6)
        ) : (
          <>
            <span className="wide-only">{address}</span>
            <span className="narrow-only">{short(address, 6)}</span>
          </>
        )}
      </code>
    </>
  )
}

export function Governors() {
  const [state, setState] = useState<State>(null)
  useEffect(() => {
    let live = true
    readGovernors(liveGovSource(), cfg.appId)
      .then((r) => {
        if (!live) return
        setState(r)
      })
      .catch((e: unknown) => live && setState({ error: e instanceof Error ? e.message : String(e) }))
    return () => {
      live = false
    }
  }, [])
  return (
    <section className="panel governors">
      <h2>Governors</h2>
      <p className="hint">
        Admin seats of gate <code>{cfg.appId}</code>. Post-quantum status is read from each seat's latest gate call: the
        signature type and any rekeyed signer recorded with it.
      </p>
      {!state && <p className="hint">Reading the seats…</p>}
      {state && 'error' in state && <p className="bad">{state.error}</p>}
      {state && 'governors' in state && (
        <div className="table-box">
          <table>
            <thead>
              <tr>
                <th>Seat</th>
                <th>Governor</th>
                <th>Post-quantum</th>
                <th className="wide-only">Last active</th>
              </tr>
            </thead>
            <tbody>
              {state.governors.map((g) => {
                const last = g.seen
                  ? `round ${g.seen.toLocaleString('en')} · ${duration(Math.max(0, state.round - g.seen))} ago`
                  : g.signature
                    ? `round ${g.signature.round.toLocaleString('en')}`
                    : '—'
                return (
                  <tr key={g.seat}>
                    <td>{g.seat}</td>
                    <td>
                      <GovernorName address={g.address} />
                    </td>
                    <td>
                      <span className={tone[pqTone(g.pq)]} title={why(g)}>
                        {pqLabel[g.pq]}
                      </span>
                      <div className="hint narrow-only">last active {last}</div>
                      {g.authAddr && (
                        <div className="hint">
                          signer <Addr a={g.authAddr} />
                        </div>
                      )}
                    </td>
                    <td className="wide-only">{last}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
