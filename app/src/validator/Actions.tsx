// Schedule (book) and cancel an upgrade window. Loaded lazily: it pulls algosdk in through build.ts and TxFlow.
// Every group is rebuilt from fresh chain state inside TxFlow's build callback, then simulated before signing.
import algosdk from 'algosdk'
import { useCallback, useMemo, useState } from 'react'
import { equal, hex, short } from '../chain'
import { cfg } from '../config'
import { flagText } from '../contract'
import { useSession } from '../session'
import { suggested } from '../tx'
import { type Built, TxFlow } from '../ui/TxFlow'
import { bookingGroup, bookingInput, bookingMode, cancelGroup, cancelInput, Refusal, stale } from './build'
import { type Chain, findNative, findReti, isSmall, live, type Node, type Release, readChain } from './find'
import { levelNames } from './layout'
import { levelGroup, platformOptions } from './level'
import { utcWindow } from './NodeCard'
import { liveSource } from './source'

const src = liveSource()
const roundSeconds = 2.8
const algo = (micro: number) => `${(micro / 1e6).toFixed(6)} ALGO`

/** The same node read again from current chain state (same permit key and delegate). */
async function fresh(node: Node): Promise<{ chain: Chain; node: Node }> {
  const chain = await readChain(src, cfg.appId)
  const nodes = node.reti
    ? await findReti(src, chain, node.reti.validator)
    : await findNative(src, chain, node.accounts[0] as string)
  const again = nodes.find((n) => equal(n.key, node.key) && n.delegate === node.delegate)
  if (!again || !equal(node.scope, again.scope)) throw new Refusal('the node or its grants changed; find it again')
  return { chain, node: again }
}

export default function Actions({ chain, node, onChanged }: { chain: Chain; node: Node; onChanged: () => void }) {
  return (
    <>
      <Schedule chain={chain} node={node} onChanged={onChanged} />
      {chain.gate.tiers && node.delegate && node.scopeOk && (
        <Automatic key={hex(node.key)} node={node} onChanged={onChanged} />
      )}
      {node.permit && <Cancel chain={chain} node={node} onChanged={onChanged} />}
    </>
  )
}

function Schedule({ chain, node, onChanged }: { chain: Chain; node: Node; onChanged: () => void }) {
  const { gate } = chain
  const { address } = useSession()
  const [releaseIx, setReleaseIx] = useState(0)
  const grantEnd = node.grants.reduce((m, g) => (g && g.expiry < m ? g.expiry : m), BigInt(gate.round + 60_000))
  const maximum = Number(grantEnd)
  const day = Math.min(gate.round + Math.round(86_400 / roundSeconds), maximum)
  const [expiry, setExpiry] = useState(maximum)
  const [hour, setHour] = useState<number | null>(null)
  const [priority, setPriority] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const small = isSmall(node, gate)
  const release: Release | undefined = chain.releases[releaseIx]
  const requested = priority ? 1n : hour === null ? 0n : BigInt(hour * 3600)
  const mode = gate.tiers && release ? bookingMode(release) : null

  const check = useMemo(() => {
    if (!release) return 'No release is approved on this gate yet: nothing to book.'
    if (priority && small === false) return 'Priority is for small validators only; the gate would refuse it.'
    try {
      bookingInput(chain, node, { release, expiry, requested, acknowledged }, 1000)
      return null
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    }
  }, [chain, node, release, expiry, requested, priority, small, acknowledged])

  const build = useCallback(async (): Promise<Built> => {
    if (!release) throw new Refusal('no approved release')
    const now = await fresh(node)
    const r = now.chain.releases.find((x) => equal(x.target, release.target))
    if (
      !r ||
      !equal(r.approvalId, release.approvalId) ||
      !equal(r.manifest, release.manifest) ||
      r.flags !== release.flags ||
      bookingMode(r) !== bookingMode(release)
    )
      throw new Refusal('this release changed, find the node again')
    const sp = await suggested()
    const minFee = Number(sp.minFee)
    if (minFee !== 1000) throw new Refusal('unexpected network fee, check the node')
    const input = bookingInput(now.chain, now.node, { release: r, expiry, requested, acknowledged }, minFee)
    const txns = bookingGroup(input, sp)
    const gateAddress = algosdk.getApplicationAddress(input.gate).toString()
    const rows: Built['summary'] = [
      ['Gate', `${input.gate} · consent ${hex(input.consent).slice(0, 12)}…`],
      ['Delegate B (signs)', <code key="b">{input.delegate}</code>],
      ...(r.proposal ? ([['Version (on-chain proposal)', r.proposal.version]] as Built['summary']) : []),
      ['Release SHA-256', <code key="t">{hex(r.target)}</code>],
      ['Manifest', <code key="m">{hex(r.manifest)}</code>],
      ...(input.mode === null
        ? []
        : ([
            ['Release flags', `${r.flags ?? 0} (${flagText(r.flags ?? 0)})`],
            [
              'Booking mode',
              ['0 · normal', '1 · early (no majority approval yet)', '2 · binary-only, acknowledged'][input.mode],
            ],
          ] as Built['summary'])),
      ['Expiry round', input.expiry.toLocaleString('en')],
      [
        'Requested window',
        requested === 0n
          ? '0 · earliest available'
          : requested === 1n
            ? '1 · priority, current UTC hour'
            : `${new Date(Number(requested) * 1000).toISOString().slice(0, 13)}:00 UTC`,
      ],
      ['Participation accounts', input.accounts.join(', ')],
    ]
    if (input.reti_)
      rows.push([
        'Réti',
        `validator ${input.reti_.validator}, node ${input.reti_.node}, pool slots ${hex(input.reti_.slots)}`,
      ])
    now.node.grants.forEach((g) => {
      if (g) rows.push(['Owner, grant', `${g.owner}, ${algosdk.encodeAddress(g.id)}`])
    })
    rows.push(
      [
        'Permit deposit',
        input.deposit
          ? `${algo(input.deposit)} to ${gateAddress}${input.mode === null ? '' : ' (permit and receipt)'}`
          : 'none (permit reused)',
      ],
      ['Application call fee', `${algo(257 * minFee)} (257 minimum fees: registry calls and opcode budget)`],
      ['Start', 'assigned by the gate at inclusion; shown here after confirmation'],
    )
    return { txns, summary: rows }
  }, [node, release, expiry, requested, acknowledged])

  const isB = address === node.delegate
  return (
    <section className="panel">
      <h2>{node.permit ? 'Replace the booking' : 'Schedule an upgrade'}</h2>
      <div className="form-row">
        <label className="field">
          {gate.tiers ? 'Release (approved, or open early)' : 'Approved release'}
          <select
            value={releaseIx}
            onChange={(e) => {
              setReleaseIx(Number(e.target.value))
              setAcknowledged(false)
            }}
          >
            {chain.releases.length === 0 && <option>none approved</option>}
            {chain.releases.map((r, i) => (
              <option key={`${hex(r.target)}/${r.early ? 'early' : 'approved'}`} value={i}>
                {r.proposal ? `${r.proposal.version} · ` : ''}
                {hex(r.target).slice(0, 8)}…{hex(r.target).slice(-4)} · manifest {hex(r.manifest).slice(0, 8)}…
                {r.flags ? ` · ${flagText(r.flags)}` : ''}
                {r.early ? ' · early, not approved by the majority' : ''}
                {r.proposal === null ? ' · not proposed' : ''}
                {r.heldBy.length ? ' · on hold' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Booking valid until
          <select value={expiry} onChange={(e) => setExpiry(Number(e.target.value))}>
            {day < maximum && <option value={day}>About a day (round {day.toLocaleString('en')})</option>}
            <option value={maximum}>
              Maximum (round {maximum.toLocaleString('en')}
              {maximum < gate.round + 60_000 ? ', grant expiry' : ', 60,000 rounds'})
            </option>
          </select>
        </label>
      </div>
      <Hours chain={chain} node={node} hour={hour} setHour={setHour} disabled={priority} />
      <label className="check">
        <input
          type="checkbox"
          checked={priority}
          disabled={small === false}
          onChange={(e) => setPriority(e.target.checked)}
        />
        Priority upgrade: start in the current UTC hour (small validators, up to {gate.priority} starts per hour)
      </label>
      {mode === 1 && (
        <p className="hint">
          Early booking (mode 1): automated attesters vouched for this binary before any majority vote. Nodes drop the
          booking if the early path closes (a concern, a hold, a binary-only proposal or a new attester set).
        </p>
      )}
      {mode === 2 && (
        <label className="check">
          <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} /> I
          acknowledge a binary-only release: Algorand's signed binaries, source code delayed, so nobody can rebuild it
          yet. The node checks Algorand's signature on every file before it installs (booking mode 2).
        </label>
      )}
      {check ? (
        <p className="notice">{check}</p>
      ) : open ? (
        <TxFlow
          build={build}
          file={node.permit ? 'booking-replace' : 'booking'}
          onDone={(r) => {
            setOpen(false)
            setDone(`Confirmed in round ${r.round.toLocaleString('en')} · ${r.txid}`)
            onChanged()
          }}
        />
      ) : (
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
            Review booking
          </button>
          {done && <span className="ok">{done}</span>}
          {!isB && node.delegate && (
            <span className="hint">
              Signed by delegate B {short(node.delegate)}: connect it, or download the unsigned group for its signer.
            </span>
          )}
        </div>
      )}
    </section>
  )
}

/** Next 24 UTC hours from the calendar box: small-validator starts, or stake reserved by larger validators. */
function Hours({
  chain,
  node,
  hour,
  setHour,
  disabled,
}: {
  chain: Chain
  node: Node
  hour: number | null
  setHour: (h: number | null) => void
  disabled: boolean
}) {
  const { gate, calendar } = chain
  const small = isSmall(node, gate) !== false
  const hours = calendar.slice(1)
  return (
    <div className="field">
      <span>
        UTC hour (next 24 h) ·{' '}
        {small ? `starts booked out of ${gate.ordinary} per hour` : 'share of online stake reserved (cap 10%)'}
      </span>
      <div className="hours">
        <button type="button" aria-pressed={hour === null} disabled={disabled} onClick={() => setHour(null)}>
          Earliest
        </button>
        {hours.map((h) => {
          const full = small ? h.starts >= gate.ordinary : h.reserved >= 100_000
          const label = `${String(((h.hour % 24) + 24) % 24).padStart(2, '0')}h`
          return (
            <button
              key={h.hour}
              type="button"
              aria-pressed={hour === h.hour}
              disabled={disabled || full}
              title={new Date(h.hour * 3_600_000).toLocaleString()}
              onClick={() => setHour(h.hour)}
            >
              {label}
              <progress max={small ? gate.ordinary : 100_000} value={small ? h.starts : h.reserved} />
              {full && 'full'}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function Cancel({ chain, node, onChanged }: { chain: Chain; node: Node; onChanged: () => void }) {
  const { address } = useSession()
  const permit = node.permit
  const candidates = useMemo(() => {
    const out: [string, string][] = []
    if (!permit) return out
    if (node.reti) {
      out.push([node.reti.owner, 'Réti validator owner'])
      if (permit.delegate !== node.reti.owner) out.push([permit.delegate, 'delegate B (needs its live grant)'])
    } else {
      const grantsLive = permit.grants.every((id) =>
        chain.grants.some((g) => equal(g.id, id) && live(g, chain.gate.round)),
      )
      if (grantsLive) out.push([permit.delegate, 'delegate B, with the booked grants'])
      for (const a of node.accounts) out.push([a, 'member, on its own (works after a revocation)'])
    }
    // Format 4: anyone may cancel a stale booking (an earlier pause cycle, a finished window, a removed release).
    if (stale(chain, permit) && address && !out.some(([a]) => a === address))
      out.push([address, 'connected account (the booking is stale: anyone may cancel it)'])
    return out
  }, [chain, node, permit, address])
  const preferred = candidates.find(([a]) => a === address)?.[0] ?? candidates[0]?.[0] ?? ''
  const [sender, setSender] = useState(preferred)
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState<string | null>(null)

  const build = useCallback(async (): Promise<Built> => {
    const now = await fresh(node)
    const sp = await suggested()
    const input = cancelInput(now.chain, now.node, sender, Number(sp.minFee))
    const txns = cancelGroup(input, sp)
    const p = now.node.permit
    return {
      txns,
      summary: [
        ['Call', input.reti_ ? 'cancelReti(validator, node, pool slots, grant)' : 'cancel(members, grants)'],
        ['Signer', <code key="s">{sender}</code>],
        ['Booking', p ? utcWindow(p.start, p.end) : 'none'],
        [
          'Grants passed',
          input.stale
            ? 'none (stale booking: the gate checks no grant)'
            : input.grants.length
              ? input.grants.map((g) => algosdk.encodeAddress(g)).join(', ')
              : 'none (member cancel)',
        ],
        ['Fee', algo(txns.reduce((sum, t) => sum + Number(t.fee), 0))],
        [
          'Effect',
          input.refund && input.payer
            ? `deletes the permit and receipt and returns their box rent to ${input.payer}; an unopened window returns to the calendar`
            : 'deletes the permit and receipt; an unopened window returns to the calendar',
        ],
      ],
    }
  }, [node, sender])

  if (!permit) return null
  return (
    <section className="panel">
      <h2>Cancel the booking</h2>
      <label className="field">
        Signed by
        <select
          value={sender}
          onChange={(e) => {
            setSender(e.target.value)
            setOpen(false)
          }}
        >
          {candidates.map(([a, why]) => (
            <option key={a} value={a}>
              {short(a, 8)} · {why}
            </option>
          ))}
        </select>
      </label>
      {open ? (
        <TxFlow
          build={build}
          file="booking-cancel"
          onDone={(r) => {
            setOpen(false)
            setDone(`Confirmed in round ${r.round.toLocaleString('en')} · ${r.txid}`)
            onChanged()
          }}
        />
      ) : (
        <div className="actions">
          <button type="button" className="btn" disabled={!sender} onClick={() => setOpen(true)}>
            Review cancellation
          </button>
          {done && <span className="ok">{done}</span>}
        </div>
      )}
    </section>
  )
}

function Automatic({ node, onChanged }: { node: Node; onChanged: () => void }) {
  const { level: previous } = node
  const [level, setLevel] = useState(previous?.level ?? 0)
  const [platform, setPlatform] = useState(previous?.platform ?? -1)
  const [decline, setDecline] = useState(false)
  const [digest, setDigest] = useState('')
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState('')
  const build = useCallback(async (): Promise<Built> => {
    const now = await fresh(node)
    const old = now.node.level
    if (
      old?.level !== previous?.level ||
      old?.platform !== previous?.platform ||
      (old && previous && !equal(old.declined, previous.declined))
    )
      throw new Refusal('automatic settings changed, find the node again')
    const change = decline ? { decline: digest } : { level, platform }
    const plan = levelGroup(now.chain, now.node, change, await suggested())
    const summary: Built['summary'] = [
      ['Gate', String(now.chain.gate.id)],
      ['Delegate B (signs)', plan.delegate],
      [
        'Node',
        now.node.reti ? `Réti ${now.node.reti.validator}, node ${now.node.reti.node}` : now.node.accounts.join(', '),
      ],
      ['Grants', plan.grants.map((g) => algosdk.encodeAddress(g)).join(', ')],
      ['New automatic level', `${plan.level} · ${levelNames[plan.level]}`],
      ['Validator platform', `${plan.platformName} (bit ${plan.platform})`],
      ['Declined SHA-256', plan.declined.some(Boolean) ? hex(plan.declined) : 'none'],
      ['Deposit', plan.deposit ? `${algo(plan.deposit)} to ${plan.to} (nonrefundable)` : 'none'],
      ['Total fees', algo(plan.txns.reduce((sum, tx) => sum + Number(tx.fee), 0))],
    ]
    if (previous?.declined.some(Boolean) && !equal(previous.declined, plan.declined))
      summary.push(['Decline removed', `${hex(previous.declined)} can be booked automatically again if covered.`])
    if (previous && plan.removing)
      summary.push(['History', 'Deletes the level and its history. A new opt-in requires another level deposit.'])
    if (plan.cancel && now.node.permit) summary.push(['Cancels automatic booking', hex(now.node.permit.target)])
    return { txns: plan.txns, summary }
  }, [node, previous, decline, digest, level, platform])
  return (
    <section className="panel">
      <h2>Automatic upgrades</h2>
      <p className="hint">
        Any account can book a majority-approved release covered by your level. Every level above manual includes
        critical binary-only updates. Windows skips those updates.
      </p>
      <div className="form-row">
        <label className="field">
          Action
          <select
            value={decline ? 'decline' : 'set'}
            onChange={(e) => {
              setDecline(e.target.value === 'decline')
              setOpen(false)
            }}
          >
            <option value="set">Set level</option>
            <option value="decline" disabled={!previous}>
              Decline release
            </option>
          </select>
        </label>
        {decline ? (
          <label className="field">
            algod SHA-256 (64 zeroes to clear)
            <input
              spellCheck={false}
              autoComplete="off"
              value={digest}
              onChange={(e) => {
                setDigest(e.target.value.trim())
                setOpen(false)
              }}
            />
          </label>
        ) : (
          <>
            <label className="field">
              Level
              <select
                value={level}
                onChange={(e) => {
                  setLevel(Number(e.target.value))
                  setOpen(false)
                }}
              >
                {levelNames.map((name, i) => (
                  <option key={name} value={i}>
                    {i} · {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Validator platform
              <select
                value={platform}
                onChange={(e) => {
                  setPlatform(Number(e.target.value))
                  setOpen(false)
                }}
              >
                <option value={-1} disabled>
                  Choose OS, CPU and package
                </option>
                {platformOptions.map(([name, bit]) => (
                  <option key={name} value={bit}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
      {decline && (
        <p className="hint">Only one digest can be declined at a time. This keeps your current level and platform.</p>
      )}
      {node.members.length > 5 && <p className="notice">Automatic bookings support up to five accounts.</p>}
      {open ? (
        <TxFlow
          build={build}
          file={decline ? 'decline-release' : 'set-level'}
          onDone={(result) => {
            setOpen(false)
            setDone(`Confirmed in round ${result.round} · ${result.txid}`)
            onChanged()
          }}
        />
      ) : (
        <div className="actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={
              decline ? !previous || !/^[0-9a-f]{64}$/i.test(digest) : platform < 0 || (!previous && level === 0)
            }
            onClick={() => setOpen(true)}
          >
            {decline ? 'Review decline' : 'Review level'}
          </button>
          {done && <span className="ok">{done}</span>}
        </div>
      )}
    </section>
  )
}
