// The guides for a node that has a permission: book, automatic upgrades, skip one version, cancel. Loaded lazily: they
// pull algosdk in through build.ts and TxFlow. Every group is rebuilt from fresh chain state inside TxFlow's build
// callback, then simulated before signing.
import algosdk from 'algosdk'
import { useCallback, useMemo, useState } from 'react'
import { equal, hex } from '../chain'
import { cfg } from '../config'
import { BINARY_ONLY, CONSENSUS, CRITICAL, flagText } from '../contract'
import { useSession } from '../session'
import { suggested } from '../tx'
import { Act, Choice, Guide, type Option, Trouble } from '../ui/Guide'
import { type Built, TxFlow } from '../ui/TxFlow'
import { bookingGroup, bookingInput, bookingMode, cancelGroup, cancelInput, Refusal, stale } from './build'
import { type Chain, findNative, findReti, isSmall, live, type Node, type Release, readChain } from './find'
import { levelNames, markerRent } from './layout'
import { levelGroup, platformOptions } from './level'
import { utcWindow } from './NodeCard'
import { liveSource } from './source'

export type Next = 'book' | 'auto' | 'cancel'
export interface GuideProps {
  chain: Chain
  node: Node
  onClose: () => void
  /** The chain changed: read the node again; with a name, open that guide after it. */
  onChanged: (next?: Next) => void
}

const src = liveSource()
const roundSeconds = 2.8
/** The gate books a node with less online stake than this at once, outside the calendar (updater.algo.ts). */
const FLOOR = 30_000_000_000n
const algo = (micro: number) => `${micro / 1e6} ALGO`

const packages: Record<string, string> = {
  deb: 'Debian or Ubuntu package',
  rpm: 'Fedora or Red Hat package',
  archive: 'Algorand archive (tar.gz)',
  func: 'FUNC',
  brew: 'Homebrew',
}
const systems: Record<string, string> = { linux: 'Linux', darwin: 'macOS', windows: 'Windows' }
/** "linux-amd64-deb" in words. */
export function platformText(name: string): string {
  const [os = '', cpu = '', kind = ''] = name.split('-')
  const chip = cpu === 'amd64' ? 'Intel or AMD' : os === 'darwin' ? 'Apple silicon' : 'ARM'
  return `${systems[os] ?? os}, ${packages[kind] ?? kind}, ${chip}`
}
const releaseTitle = (r: Release) =>
  `Algorand ${r.version ?? r.proposal?.version ?? `build ${hex(r.target).slice(0, 12)}…`}`
const releasePlatforms = (r: Release) => {
  const list = platformOptions.filter(([, bit]) => r.mask !== null && (r.mask >> BigInt(bit)) & 1n)
  return list.map(([name]) => platformText(name)).join('; ') || `build ${hex(r.target).slice(0, 12)}…`
}
/** What the governors' flags mean for the person choosing. */
function releaseNote(r: Release): string {
  const f = r.flags ?? 0
  return [
    `For ${releasePlatforms(r)}.`,
    r.early ? 'Not approved by the governors yet: only automatic checkers vouch for it.' : 'Approved by the governors.',
    f & CRITICAL ? 'Urgent fix.' : '',
    f & CONSENSUS ? 'Changes the protocol, so install it before the network switches.' : '',
    f & BINARY_ONLY ? 'Its source code is not public yet.' : '',
    r.heldBy.length ? 'On hold: a governor stopped it for now.' : '',
  ]
    .filter(Boolean)
    .join(' ')
}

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

export function BookGuide({ chain, node, onClose, onChanged }: GuideProps) {
  const { gate } = chain
  const total = node.stakes.reduce((x, y) => x + y, 0n)
  const immediate = gate.tiers && total < FLOOR
  const small = isSmall(node, gate)
  // With a known machine (automatic upgrades were set up), start from the build made for it.
  const known = node.level ? 1n << BigInt(node.level.platform) : null
  const mine = chain.releases.findIndex((r) => !r.early && known !== null && r.mask !== null && r.mask & known)
  const [at, setAt] = useState(0)
  const [releaseIx, setReleaseIx] = useState<number | null>(mine >= 0 ? mine : chain.releases.length === 1 ? 0 : null)
  const [when, setWhen] = useState<'first' | 'now' | 'hour'>('first')
  const [hour, setHour] = useState<number | null>(null)
  const grantEnd = node.grants.reduce((m, g) => (g && g.expiry < m ? g.expiry : m), BigInt(gate.round + 60_000))
  const maximum = Number(grantEnd)
  const day = Math.min(gate.round + Math.round(86_400 / roundSeconds), maximum)
  const [valid, setValid] = useState<'max' | 'day'>('max')
  const [acknowledged, setAcknowledged] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const expiry = valid === 'max' ? maximum : day
  const release: Release | undefined = releaseIx === null ? undefined : chain.releases[releaseIx]
  const requested = when === 'now' ? 1n : when === 'hour' && hour !== null ? BigInt(hour * 3600) : 0n
  const mode = gate.tiers && release ? bookingMode(release) : null
  const startText = immediate
    ? 'as soon as the booking is confirmed'
    : when === 'now'
      ? 'as soon as the booking is confirmed, in this hour'
      : when === 'hour' && hour !== null
        ? `in the hour from ${new Date(hour * 3_600_000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}, your time`
        : 'the first free time; the contract picks it'
  const refusal = useMemo(() => {
    if (!release) return null
    try {
      bookingInput(chain, node, { release, expiry, requested, acknowledged: true }, 1000)
      return null
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    }
  }, [chain, node, release, expiry, requested])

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
    const back =
      input.deposit && gate.tiers && !now.node.level ? input.deposit - markerRent(node.kind, node.members.length) : 0
    const plain: Built['plain'] = [
      ['Version', releaseTitle(r)],
      ['Built for', releasePlatforms(r)],
      ['Start', startText],
      [
        'Deposit',
        input.deposit
          ? `${algo(input.deposit)}, first booking only.${back ? ` Cancelling returns ${algo(back)}.` : ''}`
          : 'none this time',
      ],
      ['Fee', `${algo(257 * minFee)}, not returned`],
      ['Signed and paid by', <code key="b">{input.delegate}</code>],
    ]
    return { txns, summary: rows, plain }
  }, [node, release, expiry, requested, acknowledged, gate.tiers, startText])

  const headings = [
    'Which version should be installed?',
    immediate ? 'Your node can start right away' : 'When may your node restart?',
    'Check it, then sign with your booking key',
    'Your upgrade is booked',
  ]
  return (
    <Guide
      title={node.permit ? 'Change the booking' : 'Book an upgrade'}
      steps={['Version', 'Start time', 'Review and sign', 'Done']}
      at={at}
      heading={headings[at] as string}
      onClose={onClose}
      onBack={at === 1 || at === 2 ? () => setAt(at - 1) : undefined}
    >
      {at === 0 && (
        <>
          <p>
            A booking is your "yes" to one version. At the time you book, your node stops, installs that version and
            starts again. Until then nothing changes.
            {node.permit && ' This booking replaces the one you have now.'}
          </p>
          {chain.releases.length === 0 ? (
            <p className="notice">The governors have not approved any version yet, so there is nothing to book.</p>
          ) : (
            <Choice
              legend="Choose the build made for your node"
              value={releaseIx}
              onChange={(i) => {
                setReleaseIx(i)
                setAcknowledged(false)
              }}
              options={chain.releases.map((r, i) => ({
                value: i,
                title: releaseTitle(r),
                note: releaseNote(r),
                disabled: r.heldBy.length > 0,
              }))}
            />
          )}
          {mode === 1 && (
            <p className="notice">
              This is an early booking. The governors have not voted yet. If they stop the version, or the checkers
              change, your node drops the booking.
            </p>
          )}
          {mode === 2 && (
            <label className="check">
              <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
              <span>
                I understand that this is a binary-only release: Algorand signed it, but its source code comes later, so
                nobody can check yet what is inside. My node checks Algorand's signature before it installs.
              </span>
            </label>
          )}
          {refusal && <p className="notice">This cannot be booked now: {refusal}.</p>}
          <Trouble
            rows={[
              [
                'I choose the wrong build',
                'Your node refuses the files and keeps its old version. Book again with the right one; you pay the booking fee again.',
              ],
              [
                'I never book',
                'Your node keeps its old version. That is fine for a while. But a version that changes the protocol must be installed in time, or your node stops following the network.',
              ],
              [
                'A file is wrong or was changed',
                'Your node compares every file with the approval. If one differs, it installs nothing.',
              ],
            ]}
          />
          <div className="acts">
            <Act
              primary
              label="Continue"
              note="Next is the time. Nothing is booked yet."
              disabled={!release || !!refusal || (mode === 2 && !acknowledged)}
              onClick={() => setAt(1)}
            />
          </div>
        </>
      )}
      {at === 1 && (
        <>
          {immediate ? (
            <>
              <p>
                Less than 30,000 ALGO is online on this node, so it does not have to wait for a free time. Its 5 minutes
                to start open <strong>as soon as you sign</strong> and the booking is confirmed.
              </p>
              <p>So check now that the node is running and in sync, and continue only when you are ready.</p>
            </>
          ) : (
            <>
              <p>
                Your node gets a start window of up to 5 minutes and must be running then. Pick a time when you could
                look at it if something goes wrong.
              </p>
              <Choice
                legend="When should it start?"
                value={when}
                onChange={setWhen}
                options={[
                  {
                    value: 'first',
                    title: 'First free time',
                    note: 'Recommended. The contract picks the next free slot.',
                  },
                  {
                    value: 'now',
                    title: 'Now',
                    note:
                      small === false
                        ? 'Only for smaller validators.'
                        : 'Starts when you sign. Avoid the last 10 minutes of an hour: the window ends with the hour.',
                    disabled: small === false,
                  },
                  { value: 'hour', title: 'An hour I choose', note: 'One of the next 24 hours.' },
                ]}
              />
              {when === 'hour' && <Hours chain={chain} node={node} hour={hour} setHour={setHour} />}
              <p className="hint">
                Why are times limited? So that many validators are never offline together, which could slow down the
                network.
              </p>
            </>
          )}
          <Choice
            legend="How long may the booking stay valid?"
            value={valid}
            onChange={setValid}
            options={[
              {
                value: 'max',
                title: 'As long as allowed',
                note: 'Recommended. About two days, or until the permission ends.',
              },
              { value: 'day', title: 'About a day', note: 'Ends sooner if the upgrade does not happen.' },
            ]}
          />
          <Trouble
            rows={[
              [
                'My node is off at that time',
                'Nothing is installed and the old version stays. Book again; you pay the booking fee again.',
              ],
            ]}
          />
          {refusal && <p className="notice">This cannot be booked now: {refusal}.</p>}
          <div className="acts">
            <Act
              primary
              label="Review the booking"
              note="Builds it and tests it. Nothing is sent."
              disabled={!!refusal || (when === 'hour' && hour === null)}
              onClick={() => setAt(2)}
            />
          </div>
        </>
      )}
      {at === 2 && (
        <>
          <TxFlow
            build={build}
            file={node.permit ? 'booking-replace' : 'booking'}
            onDone={() => {
              setAt(3)
              onChanged()
              fresh(node).then(
                (now) => now.node.permit && setResult(utcWindow(now.node.permit.start, now.node.permit.end)),
                () => {},
              )
            }}
          />
          <Trouble
            rows={[
              [
                'There is not enough ALGO',
                'The booking key pays, not your validator account. Send it a few ALGO with a normal payment, then test again.',
              ],
              [
                'My wallet shows something else',
                'Reject it. Expect one call to the contract, for a first booking one payment to the contract, and with four or five accounts one more call.',
              ],
            ]}
          />
        </>
      )}
      {at === 3 && (
        <>
          <p className="ok">{result ? `Start window: ${result}.` : 'The booking is on-chain.'}</p>
          <p>
            Leave the node running. NodeUp checks every five minutes and does the rest. Look at your node after the
            window.
          </p>
          <Trouble
            rows={[
              ['A check fails before the install', 'Nothing is installed. The old version keeps running.'],
              [
                'The new version starts badly',
                'NodeUp sees that the node does not follow the chain and checks again on its next run. It does not go back to the old version by itself, so you have to look. Archive and FUNC installs can go back one version with a command; Debian, RPM and Homebrew packages cannot.',
              ],
              ['I changed my mind', 'Cancel before the window opens.'],
            ]}
          />
          <div className="acts">
            <Act primary label="Show my node" note="The booking and its start time." onClick={onClose} />
            <Act
              label="Cancel this booking"
              note="Frees the time. Most of the deposit comes back."
              onClick={() => onChanged('cancel')}
            />
          </div>
        </>
      )}
    </Guide>
  )
}

/** Next 24 UTC hours from the calendar box: small-validator starts, or stake reserved by larger validators. */
function Hours({
  chain,
  node,
  hour,
  setHour,
}: {
  chain: Chain
  node: Node
  hour: number | null
  setHour: (h: number) => void
}) {
  const { gate, calendar } = chain
  const small = isSmall(node, gate) !== false
  const hours = calendar.slice(1)
  return (
    <div className="field">
      <span>
        Hour, in your local time. The bar shows{' '}
        {small ? `how many of its ${gate.ordinary} starts are taken` : 'how much of its stake limit is taken'}.
      </span>
      <div className="hours">
        {hours.map((h) => {
          const full = small ? h.starts >= gate.ordinary : h.reserved >= 100_000
          const label = new Date(h.hour * 3_600_000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          return (
            <button
              key={h.hour}
              type="button"
              aria-pressed={hour === h.hour}
              disabled={full}
              title={new Date(h.hour * 3_600_000).toUTCString()}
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

const levelText: Record<number, { title: string; note: string }> = {
  1: { title: 'Urgent fixes only', note: 'Versions the governors mark as critical.' },
  2: { title: 'Everything except protocol changes', note: 'You book versions that change the protocol yourself.' },
  3: { title: 'Everything', note: 'Every version the governors approve.' },
  0: { title: 'Nothing', note: 'Turns this off. You book every upgrade yourself.' },
}

export function AutoGuide({ node, onClose, onChanged }: GuideProps) {
  return <LevelGuide node={node} onClose={onClose} onChanged={onChanged} decline={false} releases={[]} />
}
export function SkipGuide({ chain, node, onClose, onChanged }: GuideProps) {
  return <LevelGuide node={node} onClose={onClose} onChanged={onChanged} decline releases={chain.releases} />
}

/** Both write the level record: `decline` keeps the level and names one build to skip. */
function LevelGuide({
  node,
  decline,
  releases,
  onClose,
  onChanged,
}: Omit<GuideProps, 'chain'> & { decline: boolean; releases: Release[] }) {
  // The settings this guide started from; a reread of the page must not move them under the user.
  const [{ level: previous }] = useState(node)
  const [at, setAt] = useState(0)
  const [level, setLevel] = useState(previous?.level || 1)
  const [platform, setPlatform] = useState(previous?.platform ?? -1)
  const [digest, setDigest] = useState('')
  const [other, setOther] = useState(false)
  const names = useCallback(
    (d: string) => {
      const r = releases.find((x) => hex(x.target) === d)
      return r ? `${releaseTitle(r)}, ${releasePlatforms(r)}` : `build ${d}`
    },
    [releases],
  )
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
    const plain: Built['plain'] = [
      ...((decline
        ? [['Skip', plan.declined.some(Boolean) ? names(digest) : 'nothing: every covered version is allowed again']]
        : [
            ['Accept', levelText[plan.level]?.title ?? ''],
            ['Your machine', platformText(plan.platformName)],
          ]) as [string, string][]),
      ...((plan.cancel ? [['Also', 'cancels the automatic booking that is waiting now']] : []) as [string, string][]),
      ['Deposit', plan.deposit ? `${algo(plan.deposit)}, first time only, not returned` : 'none this time'],
      ['Fee', `${algo(plan.txns.reduce((sum, tx) => sum + Number(tx.fee), 0))}, not returned`],
      ['Signed and paid by', <code key="b">{plan.delegate}</code>],
    ]
    return { txns: plan.txns, summary, plain }
  }, [node, previous, decline, digest, level, platform, names])
  const steps = decline
    ? ['Version', 'Review and sign', 'Done']
    : ['What to accept', 'Your machine', 'Review and sign', 'Done']
  const review = steps.length - 2
  const headings = decline
    ? ['Which version should be skipped?', 'Check it, then sign with your booking key', 'Your choice is saved']
    : [
        'Which versions may be booked for you?',
        'What does your node run on?',
        'Check it, then sign with your booking key',
        'Your setting is saved',
      ]
  const none = '0'.repeat(64)
  return (
    <Guide
      title={decline ? 'Skip one version' : 'Automatic upgrades'}
      steps={steps}
      at={at}
      heading={headings[at] as string}
      onClose={onClose}
      onBack={at > 0 && at <= review ? () => setAt(level === 0 && !decline ? 0 : at - 1) : undefined}
    >
      {at === 0 && !decline && (
        <>
          <p>
            Normally you sign every booking. Here you say yes in advance: anyone may then book a version you accept, and
            your node installs it.
          </p>
          <Choice
            legend="Accept"
            value={level}
            onChange={setLevel}
            options={[1, 2, 3, 0].map((v) => ({
              value: v,
              title: levelText[v]?.title ?? '',
              note: levelText[v]?.note ?? '',
              disabled: v === 0 && !previous,
            }))}
          />
          <p className="notice">
            Your node may restart when you are asleep or away. And no service makes these bookings yet, so keep booking
            important versions yourself for now.
          </p>
          <Trouble
            rows={[
              [
                'A bad version is approved',
                'Your node would install it without asking you first. If you book everything yourself, you decide each time.',
              ],
              [
                'An urgent fix has no public source code yet',
                'All settings except "Nothing" accept it, because it may close a security hole. Your node checks Algorand\'s signature on it. Windows nodes skip such versions.',
              ],
              ['I want to stop', 'Choose "Nothing" here. A waiting automatic booking is removed too.'],
              ['I only want to skip one version', 'Use "Skip one version" on the Validator page.'],
            ]}
          />
          {node.members.length > 5 && (
            <p className="notice">This node has more than five accounts. Automatic bookings do not support that.</p>
          )}
          <div className="acts">
            <Act
              primary
              label="Continue"
              note={level === 0 ? 'Next you check and sign it.' : 'Next you say what your node runs on.'}
              onClick={() => setAt(level === 0 && platform >= 0 ? 2 : 1)}
            />
          </div>
        </>
      )}
      {at === 1 && !decline && (
        <>
          <p>Each system has its own files. This tells the contract which ones fit your node.</p>
          <label className="field">
            System, install type and processor
            <select value={platform} onChange={(e) => setPlatform(Number(e.target.value))}>
              <option value={-1} disabled>
                Choose one
              </option>
              {platformOptions.map(([name, bit]) => (
                <option key={name} value={bit}>
                  {platformText(name)}
                </option>
              ))}
            </select>
            <span className="hint">
              Not sure about the processor? Run <code>uname -m</code> on the node: x86_64 is Intel or AMD, arm64 and
              aarch64 are ARM.
            </span>
          </label>
          <Trouble
            rows={[
              [
                'I choose the wrong one',
                'Your node refuses the files and keeps its old version. Come back and correct it.',
              ],
            ]}
          />
          <div className="acts">
            <Act
              primary
              label="Review the setting"
              note="Builds it and tests it. Nothing is sent."
              disabled={platform < 0}
              onClick={() => setAt(2)}
            />
          </div>
        </>
      )}
      {at === 0 && decline && (
        <>
          <p>
            Use this if you do not trust one version, or want to wait with it. Nobody can then book it for you
            automatically. All other versions you accept are still booked, and you can still book this one yourself.
          </p>
          <Choice<string>
            legend="Skip"
            value={other ? 'other' : digest || null}
            onChange={(v) => {
              setOther(v === 'other')
              setDigest(v === 'other' ? '' : v)
            }}
            options={[
              ...releases
                .filter((r) => !r.early)
                .map((r): Option<string> => ({ value: hex(r.target), title: releaseTitle(r), note: releaseNote(r) })),
              { value: 'other', title: 'A build not listed here', note: 'You need the SHA-256 of its algod file.' },
              ...(previous?.declined.some(Boolean)
                ? [{ value: none, title: 'Skip nothing', note: `Allows ${names(hex(previous.declined))} again.` }]
                : []),
            ]}
          />
          {other && (
            <label className="field">
              SHA-256 of algod, 64 digits
              <input
                spellCheck={false}
                autoComplete="off"
                value={digest}
                onChange={(e) => setDigest(e.target.value.trim().toLowerCase())}
              />
            </label>
          )}
          <Trouble
            title="Good to know"
            rows={[
              [
                'I already skip another one',
                'Only one build can be skipped at a time. The new choice replaces the old one.',
              ],
              [
                'It is booked already',
                'If it was booked automatically, this cancels that booking. Your own booking stays.',
              ],
              ['Does this change my node now?', 'No. It never removes an installed version.'],
            ]}
          />
          <div className="acts">
            <Act
              primary
              label="Review"
              note="Builds the change and tests it. Nothing is sent."
              disabled={!/^[0-9a-f]{64}$/.test(digest)}
              onClick={() => setAt(1)}
            />
          </div>
        </>
      )}
      {at === review && (
        <>
          <TxFlow
            build={build}
            file={decline ? 'decline-release' : 'set-level'}
            onDone={() => {
              setAt(review + 1)
              onChanged()
            }}
          />
          <Trouble
            rows={[
              [
                'There is not enough ALGO',
                'The booking key pays, not your validator account. Send it a few ALGO with a normal payment, then test again.',
              ],
            ]}
          />
        </>
      )}
      {at === review + 1 && (
        <>
          <p className="ok">Saved on-chain.</p>
          <p>
            {decline
              ? 'Your other automatic settings did not change.'
              : level === 0
                ? 'From now on, only you book upgrades for this node.'
                : 'Your own booking always comes first. You can change this setting at any time.'}
          </p>
          <div className="acts">
            <Act primary label="Show my node" note="The current settings and any booking." onClick={onClose} />
          </div>
        </>
      )}
    </Guide>
  )
}

export function CancelGuide({ chain, node, onClose, onChanged }: GuideProps) {
  const { address } = useSession()
  const permit = node.permit
  const candidates = useMemo(() => {
    const out: [string, string][] = []
    if (!permit) return out
    if (node.reti) {
      out.push([node.reti.owner, 'The Réti validator owner'])
      if (permit.delegate !== node.reti.owner) out.push([permit.delegate, 'Your booking key'])
    } else {
      const grantsLive = permit.grants.every((id) =>
        chain.grants.some((g) => equal(g.id, id) && live(g, chain.gate.round)),
      )
      if (grantsLive) out.push([permit.delegate, 'Your booking key'])
      for (const a of node.accounts) out.push([a, 'Your validator account'])
    }
    // Format 4: anyone may cancel a stale booking (an earlier pause cycle, a finished window, a removed release).
    if (stale(chain, permit) && address && !out.some(([a]) => a === address))
      out.push([address, 'The connected account'])
    return out
  }, [chain, node, permit, address])
  const [sender, setSender] = useState(candidates.find(([a]) => a === address)?.[0] ?? candidates[0]?.[0] ?? '')
  const [at, setAt] = useState(0)

  const build = useCallback(async (): Promise<Built> => {
    const now = await fresh(node)
    const sp = await suggested()
    const input = cancelInput(now.chain, now.node, sender, Number(sp.minFee))
    const txns = cancelGroup(input, sp)
    const p = now.node.permit
    const returns = input.refund && input.payer ? now.node.receipt : null
    return {
      txns,
      plain: [
        ['Booking', p ? utcWindow(p.start, p.end) : 'none'],
        ['Deposit', returns ? `most of it goes back to ${input.payer}` : 'stays in the contract for your next booking'],
        ['Fee', algo(txns.reduce((sum, t) => sum + Number(t.fee), 0))],
        ['Signed by', <code key="s">{sender}</code>],
      ],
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

  const headings = ['Which account will sign?', 'Check it, then sign', 'The booking is cancelled']
  const release = permit && chain.releases.find((r) => equal(r.target, permit.target))
  return (
    <Guide
      title="Cancel the booking"
      steps={['Who signs', 'Review and sign', 'Done']}
      at={at}
      heading={headings[at] as string}
      onClose={onClose}
      onBack={at === 1 ? () => setAt(0) : undefined}
    >
      {at === 0 && (
        <>
          <p>
            After this, your node does not install{' '}
            {release ? <strong>{releaseTitle(release)}</strong> : 'the booked version'}
            {permit && ` at ${utcWindow(permit.start, permit.end)}`}. It keeps running what it has now.
          </p>
          <Choice
            legend="Sign with"
            value={sender}
            onChange={setSender}
            options={candidates.map(([a, who]) => ({
              value: a,
              title: who,
              note: (
                <>
                  <code>{a}</code>
                  {who === 'Your validator account' && ' Use it if you lost the booking key or ended its permission.'}
                </>
              ),
            }))}
          />
          <Trouble
            rows={[
              ['The upgrade already started', 'Too late: cancelling does not undo an installed version.'],
              [
                'I did not make this booking',
                node.level
                  ? 'You allowed automatic upgrades, so anyone may book for you. If you do not want that, choose "Nothing" there.'
                  : 'Someone else may have your booking key. Cancel with your validator account, then end the permission.',
              ],
            ]}
          />
          <div className="acts">
            <Act
              primary
              label="Review the cancellation"
              note="Builds it and tests it. Nothing is sent."
              disabled={!sender}
              onClick={() => setAt(1)}
            />
          </div>
        </>
      )}
      {at === 1 && (
        <>
          <p>This removes the booking only. The permission of your booking key stays.</p>
          <TxFlow
            build={build}
            file="booking-cancel"
            onDone={() => {
              setAt(2)
              onChanged()
            }}
          />
        </>
      )}
      {at === 2 && (
        <>
          <p className="ok">Your node will not install this version now.</p>
          {node.level && node.level.level > 0 && (
            <p className="notice">
              Automatic upgrades are still on, so someone can book it for you again. To prevent that, use "Skip one
              version" or turn them off.
            </p>
          )}
          <div className="acts">
            <Act primary label="Show my node" note="It should show no booking." onClick={onClose} />
            <Act label="Book again" note="Another version or time." onClick={() => onChanged('book')} />
          </div>
        </>
      )}
    </Guide>
  )
}
