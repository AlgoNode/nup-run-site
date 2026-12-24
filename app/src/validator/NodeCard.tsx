// What the chain says about one node: members and their grants, delegate B, the Réti assignment, and its booking.
import { address, equal, hex, short } from '../chain'
import { type Chain, isSmall, live, type Node, roundText, shareText } from './find'
import { levelNames, permitKinds, smallMarker } from './layout'

export function utcWindow(start: bigint, end: bigint): string {
  const d = (s: bigint) => new Date(Number(s) * 1000)
  const t = (s: bigint) => d(s).toISOString().slice(11, 16)
  const local = d(start).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return `${d(start).toISOString().slice(0, 10)} ${t(start)}–${t(end)} UTC (${local} local)`
}

export function NodeCard({ chain, node }: { chain: Chain; node: Node }) {
  const { gate } = chain
  const total = node.stakes.reduce((a, b) => a + b, 0n)
  const small = isSmall(node, gate)
  const p = node.permit
  const release = p ? chain.releases.find((r) => equal(r.target, p.target)) : undefined
  const stale = p
    ? [
        p.cycle !== gate.cycle && 'the gate was paused and resumed since; book again',
        !release && 'its release is no longer approved',
        release && !equal(release.approvalId, p.approvalId) && 'its release was approved again since; book again',
        p.kind === 1 && release?.early === undefined && release && 'the majority approved it since; book it normally',
        p.until <= BigInt(gate.round) && 'its expiry round has passed',
      ].filter(Boolean)
    : []
  return (
    <section className="panel">
      <h2>
        {node.reti ? `Réti validator ${node.reti.validator} · node ${node.reti.node}` : 'Your node'} ·{' '}
        {node.members.length} {node.reti ? 'pool' : 'online'} account{node.members.length === 1 ? '' : 's'}{' '}
        {node.scopeOk ? (
          <span className="badge">accounts match</span>
        ) : (
          <span className="badge bad">permission does not match these accounts</span>
        )}
      </h2>
      <p className="hint">
        Booking key: {node.delegate ? <code>{node.delegate}</code> : 'none (nobody has permission)'}
        {node.online > 0n &&
          ` · ${shareText(total, node.online)} of online stake${small === null ? '' : small ? ', small validator' : ''}`}
      </p>
      {node.reti && (
        <p className="hint">
          Owner <code title={node.reti.owner}>{short(node.reti.owner, 8)}</code> · manager{' '}
          <code title={node.reti.manager}>{short(node.reti.manager, 8)}</code> · pools{' '}
          {node.reti.pools.map((x) => (x ? `app ${x}` : '—')).join(', ')}
        </p>
      )}
      <div className="table-box">
        <table>
          <thead>
            <tr>
              <th>{node.reti ? 'Pool account' : 'Validator account'}</th>
              <th>Stake</th>
              {!node.reti && <th>Permission</th>}
            </tr>
          </thead>
          <tbody>
            {node.members.map((m, i) => {
              const a = address(m)
              const g = node.grants[i]
              return (
                <tr key={a}>
                  <td>
                    <code title={a}>{short(a, 8)}</code>
                  </td>
                  <td>{shareText(node.stakes[i] ?? 0n, node.online)}</td>
                  {!node.reti && <td>{grantText(g ?? null, gate.round)}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {node.reti && (
        <p className="hint">Permission from the Réti owner: {grantText(node.grants[0] ?? null, gate.round)}</p>
      )}
      {p ? (
        <p className={stale.length ? 'notice' : 'ok'}>
          Booked:{' '}
          {release?.version ? (
            <strong title={hex(p.target)}>Algorand {release.version}</strong>
          ) : (
            <code title={hex(p.target)}>{hex(p.target).slice(0, 12)}…</code>
          )}{' '}
          · {utcWindow(p.start, p.end)} ·{' '}
          {p.weight > smallMarker
            ? 'small-validator start'
            : `${(Number(p.weight) / 10_000).toFixed(2)}% of online stake reserved`}{' '}
          · booking expires round {p.until.toLocaleString('en')}
          {p.kind !== null && ` · ${permitKinds[p.kind] ?? `kind ${p.kind}`} booking`}
          {stale.length > 0 && ` · void: ${stale.join('; ')}`}
        </p>
      ) : (
        <p className="hint">No upgrade is booked.</p>
      )}
      {gate.tiers && (
        <p className="hint">
          Automatic upgrades:{' '}
          {node.level ? (
            <>
              level {node.level.level} ({levelNames[node.level.level] ?? 'unknown'}) · platform bit{' '}
              {node.level.platform}
              {node.level.declined.some((b) => b) && (
                <>
                  {' '}
                  · declined <code title={hex(node.level.declined)}>{hex(node.level.declined).slice(0, 12)}…</code>
                </>
              )}
              {node.level.lastApproval.some((b) => b) &&
                ` · last automatic booking ${node.level.lastVersion} (cycle ${node.level.lastCycle})`}
            </>
          ) : (
            'off, you book each upgrade yourself'
          )}
          .
        </p>
      )}
    </section>
  )
}

function grantText(g: Node['grants'][number], round: number) {
  if (!g) return <span className="bad">none</span>
  const id = address(g.id)
  const state = !g.active ? 'ended' : live(g, round) ? `active to ${roundText(g.expiry, round)}` : 'expired'
  return (
    <span className={live(g, round) ? undefined : 'bad'}>
      <code title={id}>{short(id)}</code> · {state}
    </span>
  )
}
