// The action panels for a seat, the guardian or an automated attester: release votes (approve, reject, hold, abstain,
// withdraw), the other majority matters, check-in, pause and (gates with proposals, seats and attesters) propose. Each choice opens TxFlow with a group built from fresh chain state.
// Loaded lazily by GovActions, with algosdk, only for a role holder.
import algosdk from 'algosdk'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { hex, short } from '../chain'
import { guardian, hasMethod, num, upgradeWindow } from '../contract'
import { method } from '../tx'
import { TxFlow } from '../ui/TxFlow'
import { type Action, type ReleaseCheck, releaseCheck, review } from './build'
import type { GovActionsProps } from './GovActions'
import { Propose } from './ProposeForm'
import { type Picked, ReleasePicker, useProposals } from './ReleasePicker'
import { parseDigest, type Roles } from './roles'

type Props = GovActionsProps & { roles: Roles; address: string }

/** Runs one action through TxFlow; the build callback changes only when the action does, not on state polls. */
function Flow({ action, address }: { action: Action; address: string }) {
  const run = useCallback(() => review(action, address), [action, address])
  return <TxFlow build={run} file={action.method} />
}

const hours = (rounds: bigint | number) => Math.round((Number(rounds) * 2.8) / 3600)

export default function Actions({ gate, round, releases, roles, address }: Props) {
  const [action, setAction] = useState<Action | null>(null)
  const paused = (num(gate, 'cycle') ?? 0n) % 2n === 1n
  const seat = roles.seat
  const pauser = seat !== null || guardian(gate) === address
  // An approved renounce, ready and under the current keys: anyone may carry it out (renounce()).
  const renounce = gate.upgrades[2]
  const now = BigInt(Math.floor(Date.now() / 1000))
  const renounceReady =
    !!renounce &&
    renounce.epoch === (num(gate, 'epoch') ?? 0n) &&
    now >= renounce.ready &&
    now <= renounce.ready + upgradeWindow
  return (
    <section className="panel gov-actions">
      {seat !== null && <ReleaseVote {...{ releases, round, address, seat, gate }} onAction={setAction} />}
      {seat !== null && <OtherMatters releases={releases} paused={paused} onAction={setAction} />}
      {(seat !== null || roles.auto) && hasMethod('proposeRelease') && (
        <Propose address={address} seat={seat} gate={gate} releases={releases} />
      )}
      {action && (
        <div className="gov-flow">
          <h3>
            {action.method}
            <button type="button" className="btn" onClick={() => setAction(null)}>
              Close
            </button>
          </h3>
          <Flow
            key={JSON.stringify(action, (_, v) =>
              v instanceof Uint8Array ? hex(v) : typeof v === 'bigint' ? String(v) : v,
            )}
            action={action}
            address={address}
          />
        </div>
      )}
      <div className="actions">
        {seat !== null && hasMethod('checkIn') && (
          <button type="button" className="btn" onClick={() => setAction({ method: 'checkIn', args: [] })}>
            Check in
          </button>
        )}
        {seat !== null && hasMethod('attestRelease') && (
          <a className="btn" href="#/attest">
            Attest a release
          </a>
        )}
        {pauser && !paused && (
          <button type="button" className="btn btn-danger" onClick={() => setAction({ method: 'pause', args: [] })}>
            Pause installations now
          </button>
        )}
        {renounceReady && (
          <button type="button" className="btn btn-danger" onClick={() => setAction({ method: 'renounce', args: [] })}>
            Carry out the approved renounce
          </button>
        )}
      </div>
      {seat !== null && gate.seen && (
        <p className="hint">
          Seat {seat} last active{' '}
          {gate.seen[seat] ? `${hours(BigInt(round) - (gate.seen[seat] as bigint))} h ago` : 'never'}: check in so the
          others can see this seat is staffed.
        </p>
      )}
      {pauser && !paused && (
        <p className="hint">
          One signature pauses{roles.guardian ? ' (you are the guardian)' : ''}. Resuming takes a majority, and every
          validator must book again.
        </p>
      )}
    </section>
  )
}

function ReleaseVote({
  releases,
  round,
  address,
  seat,
  gate,
  onAction,
}: Pick<Props, 'releases' | 'round' | 'address' | 'gate'> & { seat: number; onAction: (a: Action) => void }) {
  const [picked, setPicked] = useState<Picked | null>(null)
  // Proposals change rarely: read them again about every minute of rounds.
  const proposals = useProposals(Math.floor(round / 20))
  // The hold table read for this target and address; kept across round polls so Approve never flickers on.
  const [check, setCheck] = useState<{ key: string; c: ReleaseCheck | null } | null>(null)
  const holds = hasMethod('hold')
  const key = picked ? `${hex(picked.target)}/${address}` : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read the hold table when the target or round changes
  useEffect(() => {
    if (!picked || !holds) return
    let live = true
    releaseCheck(picked.target, address, BigInt(round))
      .then((c) => live && setCheck({ key, c }))
      .catch(() => live && setCheck((old) => (old?.key === key ? old : { key, c: null })))
    return () => {
      live = false
    }
  }, [key, round, holds])
  const current = check?.key === key ? check.c : null
  const pending = holds && !!picked && check?.key !== key
  const targetHex = picked ? hex(picked.target) : ''
  const pointer = gate.holds.get(address)
  const myHold = pointer && pointer.until > BigInt(round) ? pointer : null
  const holdLength = num(gate, 'holdRounds')
  const blocker = current?.others[0]
  // Votes about a release name its bundle: manifest and release flags.
  const release =
    picked?.manifest && picked.flags !== null
      ? { target: picked.target, manifest: picked.manifest, flags: picked.flags }
      : null
  const vote = (m: string, args: algosdk.ABIValue[]) =>
    onAction({ method: m, args, release: release ?? (picked ? { target: picked.target } : undefined) })
  const holderName = (a: string) => {
    const s = gate.seats.indexOf(a)
    return s >= 0 ? `seat ${s}` : short(a)
  }
  return (
    <div className="gov-vote">
      <h2>Your vote</h2>
      <p className="hint">
        Seat {seat} · sequence {String(num(gate, 'sequence') ?? '?')}.
      </p>
      <ReleasePicker releases={releases} onChange={setPicked} proposals={proposals} />
      <div className="actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!release || !!blocker || pending}
          title={pending ? 'Reading the hold table' : undefined}
          onClick={() => release && vote('approveRelease', [release.target, release.manifest, release.flags])}
        >
          Approve
        </button>
        {method('reject') && (
          <button
            type="button"
            className="btn"
            disabled={!release}
            onClick={() => release && vote('reject', [release.target, release.manifest, release.flags])}
          >
            Reject
          </button>
        )}
        {holds && (
          <button
            type="button"
            className="btn"
            disabled={!picked || !!current?.used}
            title={current?.used ? 'You held this digest before; each address can hold it once.' : undefined}
            onClick={() => picked && vote('hold', [picked.target])}
          >
            Hold
          </button>
        )}
        {method('abstain') && (
          <button type="button" className="btn" onClick={() => vote('abstain', [])}>
            Abstain
          </button>
        )}
        <button type="button" className="btn" onClick={() => vote('withdrawVote', [])}>
          Withdraw my vote
        </button>
      </div>
      {blocker && release && (
        <p className="warn">
          Approve is off while {holderName(blocker.holder)}'s hold runs (until round{' '}
          {blocker.until.toLocaleString('en')}, about {hours(blocker.until - BigInt(round))} h).{' '}
          <button
            type="button"
            className="link"
            onClick={() => vote('approveRelease', [release.target, release.manifest, release.flags])}
          >
            Simulate it anyway
          </button>
        </p>
      )}
      {current?.mine && <p className="hint">You hold this release; your approval ends the hold and counts at once.</p>}
      {myHold && targetHex && hex(myHold.target) !== targetHex && (
        <p className="warn">
          You hold {short(hex(myHold.target), 6)} until round {myHold.until.toLocaleString('en')}. Approve, reject,
          withdraw or a new hold ends it; abstain and check-in do not.
        </p>
      )}
      {holds && holdLength !== null && (
        <p className="hint">
          A hold blocks approval by others for {holdLength.toLocaleString('en')} rounds (about {hours(holdLength)} h);
          you can hold each release once. Abstain marks the seat active and keeps your ballot.
        </p>
      )}
    </div>
  )
}

// Bounds from the contract's asserts (contract/updater.algo.ts), checked here only to explain a mistake early.
const bounds: Record<string, [bigint, bigint]> = {
  'setSmallPolicy.ordinary': [1n, 60n],
  'setSmallPolicy.threshold': [1n, 100_000n],
  'setGrowthReserve.basisPoints': [0n, 10_000n],
  'setHoldRounds.rounds': [1300n, 216_000n],
  // Format 4 and later: setPolicy replaces the three votes above.
  'setPolicy.ordinary': [1n, 60n],
  'setPolicy.threshold': [1n, 100_000n],
  'setPolicy.basisPoints': [0n, 10_000n],
  'setPolicy.rounds': [1300n, 216_000n],
  'setAutoAttesters.early': [0n, 5n],
  'approveUpgrade.target': [0n, 2n],
  'cancelUpgrade.target': [0n, 2n],
}
const labels: Record<string, string> = {
  removeRelease: 'Remove release',
  replaceAdmins: 'Replace admins',
  setAutoAttesters: 'Set automated attesters',
  setHoldRounds: 'Set hold length',
  rotateGuardian: 'Rotate guardian',
  setSmallPolicy: 'Set small-validator policy',
  setGrowthReserve: 'Set growth reserve',
  setPolicy: 'Set calendar and hold policy',
  resume: 'Resume installations',
  approveUpgrade: 'Approve a contract upgrade',
  cancelUpgrade: 'Cancel a pending upgrade',
}
const hints: Record<string, string> = {
  'replaceAdmins.admins':
    'One address per line; 3 to 11 seats, an odd number. Kept addresses keep their last-active round.',
  'setAutoAttesters.keys': 'Up to 5 addresses, one per line; an empty list clears every slot.',
  'setHoldRounds.rounds': '1,300 to 216,000 rounds (about 1 hour to 7 days); applies to later holds only.',
  'setSmallPolicy.threshold': 'Millionths of online stake: 10,000 is 1%.',
  'setGrowthReserve.basisPoints': 'Basis points: 500 is 5%.',
  'setPolicy.ordinary': 'Ordinary small-validator starts per hour, 1 to 60.',
  'setPolicy.maximum': 'Most small-validator starts per hour, priority included; at least the ordinary limit.',
  'setPolicy.threshold': 'Small-validator threshold in millionths of online stake: 10,000 is 1%.',
  'setPolicy.basisPoints': 'Growth reserve of the stake-weighted calendar in basis points: 500 is 5%.',
  'setPolicy.rounds': 'Hold length, 1,300 to 216,000 rounds (about 1 hour to 7 days); applies to later holds only.',
  'setAutoAttesters.early':
    'Automated vouches that open a release early, 0 to the number of keys; 0 closes the early path. A new set voids earlier vouches.',
  'approveUpgrade.target': '0 the gate, 1 its delegation registry, 2 give up upgrades for good (every other field 0).',
  'approveUpgrade.approval':
    'SHA-512/256 over the 4,096-byte pages of the new approval program (GOVERNANCE.md "Upgrade step by step").',
  'approveUpgrade.clear': 'The same hash of the new clear program.',
  'approveUpgrade.commit': 'The source commit the programs were built from, 32 bytes.',
  'approveUpgrade.pages': 'Extra program pages; 0 with the two sizes below keeps the sizes.',
  'approveUpgrade.format': 'Interface number clients check; not 0 for targets 0 and 1.',
  'cancelUpgrade.target': '0 the gate, 1 its delegation registry, 2 the pending renounce.',
}

/** Reads one field's text as the ABI value, or returns why it is not valid. */
function parseField(m: string, name: string, type: string, text: string): algosdk.ABIValue | string {
  if (type === 'address[]') {
    const list = text.split(/[\s,]+/).filter(Boolean)
    const bad = list.find((a) => !algosdk.isValidAddress(a))
    if (bad) return `not an address: ${short(bad)}`
    if (m === 'setAutoAttesters' && list.length > 5) return 'at most 5 automated attesters'
    if (m === 'replaceAdmins' && (list.length < 3 || list.length > 11 || list.length % 2 === 0))
      return '3 to 11 seats, an odd number'
    if (new Set(list).size !== list.length) return 'an address appears twice'
    return list
  }
  if (type === 'address') return algosdk.isValidAddress(text.trim()) ? text.trim() : 'not an address'
  if (type === 'byte[32]')
    return parseDigest(text) ?? (m === 'removeRelease' ? 'pick a release' : '32 bytes: 64 hex characters or base64')
  if (!/^\d+$/.test(text.trim())) return 'a whole number'
  if (type === 'uint8' && BigInt(text.trim()) > 255n) return 'at most 255'
  const v = BigInt(text.trim())
  const b = bounds[`${m}.${name}`]
  return b && (v < b[0] || v > b[1]) ? `between ${b[0].toLocaleString('en')} and ${b[1].toLocaleString('en')}` : v
}

function OtherMatters({
  releases,
  paused,
  onAction,
}: {
  releases: GovActionsProps['releases']
  paused: boolean
  onAction: (a: Action) => void
}) {
  const available = Object.keys(labels).filter((m) => method(m) && (m !== 'resume' || paused))
  const [m, setM] = useState(available[0] ?? '')
  const [values, setValues] = useState<Record<string, string>>({})
  const fields = useMemo(() => (method(m)?.args ?? []).filter((a) => a.name !== 'sequence'), [m])
  const parsed = fields.map((f) => parseField(m, f.name ?? '', String(f.type), values[f.name ?? ''] ?? ''))
  const policy =
    (m === 'setSmallPolicy' || m === 'setPolicy') &&
    typeof parsed[0] === 'bigint' &&
    typeof parsed[1] === 'bigint' &&
    parsed[1] < parsed[0]
  const errors = parsed.map((p) => (typeof p === 'string' ? p : null))
  if (!available.length) return null
  return (
    <div className="gov-matters">
      <h2>Other matters</h2>
      <label className="field">
        Decision (a majority of seats signs the same call at the same sequence)
        <select
          value={m}
          onChange={(e) => {
            setM(e.target.value)
            setValues({})
          }}
        >
          {available.map((x) => (
            <option key={x} value={x}>
              {labels[x]}
            </option>
          ))}
        </select>
      </label>
      {fields.map((f, i) => {
        const name = f.name ?? ''
        const set = (v: string) => setValues((s) => ({ ...s, [name]: v }))
        return String(f.type) === 'byte[32]' && m === 'removeRelease' ? (
          <ReleasePicker
            key={name}
            releases={releases}
            approvedOnly
            manifest={false}
            onChange={(p) => set(p ? hex(p.target) : '')}
          />
        ) : (
          <div key={name} className="field">
            <label htmlFor={`gov-${m}-${name}`}>
              {name} ({String(f.type)})
            </label>
            {String(f.type) === 'address[]' ? (
              <textarea
                id={`gov-${m}-${name}`}
                rows={4}
                value={values[name] ?? ''}
                onChange={(e) => set(e.target.value)}
                spellCheck={false}
              />
            ) : (
              <input
                id={`gov-${m}-${name}`}
                value={values[name] ?? ''}
                onChange={(e) => set(e.target.value)}
                spellCheck={false}
              />
            )}
            {hints[`${m}.${name}`] && <span className="hint">{hints[`${m}.${name}`]}</span>}
            {values[name] !== undefined && errors[i] && <span className="bad">{errors[i]}</span>}
          </div>
        )
      })}
      {policy && <p className="bad">The total hourly limit must be at least the ordinary limit.</p>}
      <button
        type="button"
        className="btn btn-primary"
        disabled={errors.some(Boolean) || policy}
        onClick={() => onAction({ method: m, args: parsed as algosdk.ABIValue[] })}
      >
        Review {labels[m]?.toLowerCase()}
      </button>
    </div>
  )
}
