// The governor guide (nodeup/B146): asks which seat you hold and what you want to do, says what it does, then signs in
// Pera or Lute, or hands out goal commands for the same call. Loaded only when opened: it brings algosdk.
import type algosdk from 'algosdk'
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { equal, getJson, hex, short } from '../chain'
import { cfg } from '../config'
import { flagText, type GateState, num } from '../contract'
import type { GateBoxes } from '../read/boxes'
import { useName } from '../read/names'
import { useSession } from '../session'
import { Act, Choice, Facts, Guide, type Pair, Trouble } from '../ui/Guide'
import { TxFlow } from '../ui/TxFlow'
import { type Action, readLive, releaseBallot, review, type Tally, tally } from './build'
import { commands, type Key, shown } from './commands'
import { type ProposedRelease, useProposals } from './ReleasePicker'

type Task = 'checkIn' | 'vote' | 'hold' | 'pause'
type Verdict = 'approveRelease' | 'reject' | 'hold'
type How = 'wallet' | Key
const steps = ['Your seat', 'Your task', 'Your answer', 'Your key', 'Sign and send', 'Done']
const titles: Record<string, string> = {
  checkIn: 'Check in',
  approveRelease: 'Approve',
  reject: 'Vote against',
  hold: 'Ask for more time',
  pause: 'Stop all new installations',
}
const docs = `https://github.com/AlgoNode/nodely-updater/blob/v${cfg.updater}/docs/GOVERNANCE.md`
const secondsPerRound = 2.8
/** The Governance page calls a seat quiet after this many rounds (about a week). */
const QUIET = 216_000n

function hoursText(rounds: bigint): string {
  const h = (Number(rounds) * secondsPerRound) / 3600
  return h < 48 ? `about ${Math.max(1, Math.round(h))} hours` : `about ${Math.round(h / 24)} days`
}
function agoText(rounds: bigint): string {
  const h = (Number(rounds) * secondsPerRound) / 3600
  return h < 1 ? 'less than an hour ago' : h < 48 ? `${Math.round(h)} hours ago` : `${Math.round(h / 24)} days ago`
}

/** One algod file of a proposed version, still waiting for its majority. */
export interface Waiting {
  id: string
  version: string
  platforms: string[] | null
  target: Uint8Array
  manifest: Uint8Array
  flags: number
  tally: Tally
}

/** Proposed files nobody approved yet, newest version first, each with its votes at the current sequence. */
export function waitingFiles(
  proposals: ProposedRelease[],
  releases: GateBoxes['releases'],
  state: GateState,
): Waiting[] {
  const sequence = num(state, 'sequence') ?? 0n
  return proposals.flatMap((p) =>
    p.digests.flatMap((target, i) => {
      const flags = p.flags ?? 0
      if (releases.some((r) => equal(r.target, target))) return []
      return {
        id: `${hex(target)}/${hex(p.manifest)}/${flags}`,
        version: p.version,
        platforms: p.platforms[i] ?? null,
        target,
        manifest: p.manifest,
        flags,
        tally: tally(state.ballots, releaseBallot(sequence, target, p.manifest, flags), true),
      }
    }),
  )
}

const votes = (t: Tally) => `${t.approvals} of ${t.needed} votes${t.rejects ? `, ${t.rejects} against` : ''}`

function SeatName({ i, a }: { i: number; a: string }) {
  const name = useName(a)
  return (
    <>
      Seat {i} · {name ?? short(a)}
    </>
  )
}

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="cmd">
      <pre>{text}</pre>
      <button
        type="button"
        className="copy"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(
            () => setCopied(true),
            () => {},
          )
        }
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}

export default function GovGuide({
  state,
  boxes,
  round,
  onClose,
}: {
  state: GateState
  boxes: GateBoxes | null
  round: number
  onClose: () => void
}) {
  const session = useSession()
  const [at, setAt] = useState(0)
  const [chosen, setSeat] = useState<number | null>(null)
  const [task, setTask] = useState<Task | null>(null)
  const [verdict, setVerdict] = useState<Verdict | null>(null)
  const [fileId, setFileId] = useState<string | null>(null)
  const [how, setHow] = useState<How>('wallet')
  const [sure, setSure] = useState(false)
  const [signer, setSigner] = useState<string | null>(null)
  const [after, setAfter] = useState<{ round: number; tally: Tally | null; decided: boolean } | null>(null)
  // The call to sign, fixed when the last question is answered: a new block never changes what is on the screen.
  const [action, setAction] = useState<{ a: Action; sequence: bigint; since: bigint } | null>(null)

  const mine = session.address ? state.seats.indexOf(session.address) : -1
  const seat = chosen ?? (mine >= 0 ? mine : null)
  const addr = seat === null ? null : (state.seats[seat] ?? null)
  const seen = (i: number) => state.seen?.[i] || null
  const paused = (num(state, 'cycle') ?? 0n) % 2n === 1n
  const majority = Math.floor(state.seats.length / 2) + 1
  const sequence = num(state, 'sequence') ?? 0n

  const proposals = useProposals(Math.floor(round / 20))
  const files = useMemo(
    () => (proposals && boxes ? waitingFiles(proposals, boxes.releases, state) : null),
    [proposals, boxes, state],
  )
  const file = files?.find((f) => f.id === fileId) ?? files?.[0] ?? null

  // Another key may sign for the seat (a rekeyed account); goal needs its address.
  useEffect(() => {
    if (!addr) return
    let live = true
    setSigner(null)
    getJson<{ 'auth-addr'?: string }>(cfg.algod, `/v2/accounts/${addr}?exclude=all`)
      .then((r) => live && setSigner(r['auth-addr'] ?? addr))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [addr])

  const call = task === 'vote' ? verdict : task
  const again = (t: Task | null) => {
    setTask(t)
    setVerdict(null)
    setSure(false)
    setAction(null)
    setAfter(null)
    setAt(t ? 2 : 1)
  }
  const answer = () => {
    if (seat === null || !call) return
    const release = file && { target: file.target, manifest: file.manifest, flags: file.flags }
    const args: Record<string, algosdk.ABIValue[]> = {
      approveRelease: file ? [file.target, file.manifest, file.flags] : [],
      reject: file ? [file.target, file.manifest, file.flags] : [],
      hold: file ? [file.target] : [],
    }
    const about = call === 'checkIn' || call === 'pause' ? undefined : (release ?? undefined)
    setAction({ a: { method: call, args: args[call] ?? [], release: about }, sequence, since: BigInt(round) })
    setAt(3)
  }
  const finish = useCallback(async () => {
    const now = await readLive()
    const r = action?.a.release
    const voted = r?.manifest && r.flags !== undefined && action
    setAfter({
      round: Number(now.round),
      tally: voted
        ? tally(
            now.state.ballots,
            releaseBallot(action.sequence, r.target, r.manifest as Uint8Array, r.flags as number),
            true,
          )
        : null,
      decided: !!action && now.sequence > action.sequence,
    })
    setAt(5)
  }, [action])

  const back = at > 0 && at < 5 ? () => setAt(at - 1) : undefined
  const guide = (heading: string, children: ReactNode, backNote?: string) => (
    <Guide {...{ title: 'Governor guide', steps, at, heading, onClose, onBack: back, backNote }}>{children}</Guide>
  )
  const next = (disabled: boolean, note: string, go = () => setAt(at + 1)) => (
    <div className="acts">
      <Act primary label="Continue" note={note} disabled={disabled} onClick={go} />
    </div>
  )
  const which = file && files && (
    <Choice
      legend="Which file is it about?"
      value={file.id}
      onChange={(v) => {
        setFileId(v)
        setVerdict(null)
      }}
      options={files.map((f) => ({
        value: f.id,
        title: `Algorand ${f.version} · ${f.platforms?.join(', ') ?? 'unknown system'}`,
        note: `algod ${hex(f.target).slice(0, 12)}… · ${votes(f.tally)}`,
      }))}
    />
  )

  if (at === 0)
    return guide(
      'Which seat do you hold?',
      <>
        <p>
          This guide asks a few questions. At the end you sign in Pera or Lute, or copy commands for goal. Never type
          your 25 words on this page or any other.
        </p>
        <Choice
          legend="Pick your address"
          value={seat}
          onChange={setSeat}
          options={state.seats.map((a, i) => {
            const last = seen(i)
            return {
              value: i,
              title: (
                <>
                  <SeatName i={i} a={a} />
                  {!last && <span className="badge badge-accent">start here</span>}
                </>
              ),
              note: (
                <>
                  <code>{short(a)}</code> ·{' '}
                  {last ? `last active ${agoText(BigInt(round) - last)}` : 'has never signed anything yet'}
                </>
              ),
            }
          })}
        />
        {next(seat === null, 'Next you say what you want to do.')}
        <Trouble
          title="Good to know"
          rows={[
            [
              'My address is not in the list',
              'You do not hold a seat now. A majority of the governors can change the seats.',
            ],
            ['I only have the 25 words', 'Import them into Pera, Lute or your own goal wallet first.'],
          ]}
        />
      </>,
    )

  if (at === 1 && seat !== null) {
    const last = seen(seat)
    const none = files !== null && files.length === 0
    const top = files?.[0]
    return guide(
      'What do you want to do?',
      <>
        {!last && (
          <p className="notice">
            Seat {seat} has never signed anything. Check in first: it proves that your key works, before a vote depends
            on it.
          </p>
        )}
        {paused && (
          <p className="notice">
            New installations are stopped now. To start them again, {majority} governors must vote for it with goal:{' '}
            <a href={`${docs}#pause-and-resume`}>how to resume</a>.
          </p>
        )}
        <Choice
          legend="Choose one"
          value={task}
          onChange={setTask}
          options={[
            {
              value: 'checkIn',
              title: 'Show that my seat is staffed',
              note: `A check-in. It is not a vote and changes nothing else. The page calls a seat quiet after ${hoursText(QUIET)} without a signature.`,
            },
            {
              value: 'vote',
              title: 'Vote on a new Algorand version',
              note: none
                ? 'Nothing is waiting for a vote now.'
                : top
                  ? `Waiting: Algorand ${top.version}, with ${votes(top.tally)}.`
                  : 'Reading the proposed versions…',
              disabled: !top,
            },
            {
              value: 'hold',
              title: 'Ask for more time to check a version',
              note: `Nobody else can approve it for ${hoursText(num(state, 'holdRounds') ?? 0n)}. You can do this once for each file.`,
              disabled: !top,
            },
            {
              value: 'pause',
              title: 'Something is wrong: stop new installations',
              note: paused
                ? 'They are stopped already.'
                : `You can do this alone. To start again, ${majority} of ${state.seats.length} governors must agree.`,
              disabled: paused,
            },
          ]}
        />
        {next(task === null, 'You see what will happen before you sign anything.')}
        <p className="hint">
          Change the seats, remove a version, start again after a stop: these are votes on longer values, made with
          goal. See the <a href={docs}>governor documentation</a>.
        </p>
      </>,
      'Choose another seat.',
    )
  }

  if (at === 2 && task === 'checkIn')
    return guide(
      'This is what a check-in does',
      <>
        <p>
          It writes on-chain that the key of seat {seat} signed something now. The other governors see that you can vote
          when it matters.
        </p>
        <Facts
          rows={[
            ['Costs', '0.001 ALGO, or 0.003 ALGO with a Falcon key'],
            ['Changes', '“Last active” of your seat, nothing else'],
            ['Your votes', 'stay as they are'],
          ]}
        />
        {next(false, 'Next: how you sign.', answer)}
      </>,
      'Choose something else.',
    )
  if (at === 2 && task === 'pause')
    return guide(
      'Are you sure you want to stop everything?',
      <>
        <p>Use this if a version looks harmful, or a governor key was stolen. It works at once.</p>
        <Facts
          rows={[
            ['Stops', 'every new booking, on every node'],
            ['Voids', 'every booking made before, and every open vote'],
            ['Does not stop', 'a node that is already installing'],
            [
              'To start again',
              `${majority} of ${state.seats.length} governors must vote for it, then each validator books again`,
            ],
          ]}
        />
        <label className="check">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
          <span>I understand that I cannot undo this alone.</span>
        </label>
        {next(!sure, 'Next: how you sign.', answer)}
        <Trouble
          title="Is there a smaller step?"
          rows={[['I only doubt one version', 'Go back and ask for more time on that version, or vote against it.']]}
        />
      </>,
      'Choose something else.',
    )
  if (at === 2 && !file) return guide('Nothing is waiting for a vote', <p>Every proposed file is approved.</p>)
  if (at === 2 && task === 'hold' && file)
    return guide(
      'Which version needs more time?',
      <>
        <p>
          For {hoursText(num(state, 'holdRounds') ?? 0n)} no other governor can approve this file. Votes already given
          stay.
        </p>
        {which}
        <Facts
          rows={[
            [
              'Costs',
              'a deposit of 0.016 to 0.0646 ALGO, not returned, and the network fees. You see the exact sum before you sign.',
            ],
            ['Your vote', 'is taken back now; vote again when you have checked'],
            ['Works', 'once for each file, ever'],
          ]}
        />
        {next(false, 'Next: how you sign.', answer)}
      </>,
      'Choose something else.',
    )
  if (at === 2 && file) {
    const set = file.platforms?.some((p) => p.includes('windows')) ? 'func-windows' : 'algorand'
    return guide(
      'What did your own check say?',
      <>
        <p>
          Your vote says: “I checked these files myself.” This page is not proof of the hashes. Compare them with your
          own result.
        </p>
        {which}
        <Facts
          rows={[
            ['algod hash', <code key="t">{hex(file.target)}</code>],
            ['Manifest hash', <code key="m">{hex(file.manifest)}</code>],
            ['Marked as', file.flags ? flagText(file.flags) : 'a normal version'],
          ]}
        />
        <details className="exact">
          <summary>How do I check?</summary>
          <p>
            On a computer with the signed NodeUp source, build the manifest again with{' '}
            <a href={`${docs}#one-command-per-version`}>one command</a> (set <code>{set}</code>). It must print the two
            hashes above. Use every option shown there: without <code>--tap</code> the manifest hash is different.
          </p>
          <p>
            Then read Algorand's release notes: is “{file.flags ? flagText(file.flags) : 'a normal version'}” right? All
            checks: <a href={`${docs}#check-a-release-before-you-vote`}>check a release before you vote</a>.
          </p>
        </details>
        <Choice
          legend="Your answer"
          value={verdict}
          onChange={setVerdict}
          options={[
            {
              value: 'approveRelease',
              title: 'Both hashes are the same as mine',
              note: `Approve. With ${file.tally.needed} votes, validators can book it.`,
            },
            {
              value: 'reject',
              title: 'Something is different or looks wrong',
              note:
                state.seats.length >= 5
                  ? 'Vote against it. Each vote against raises the votes needed by one.'
                  : 'Takes back your approval.',
            },
            {
              value: 'hold',
              title: 'I have not finished checking',
              note: `Ask for more time. Nobody else can approve it for ${hoursText(num(state, 'holdRounds') ?? 0n)}.`,
            },
          ]}
        />
        {next(verdict === null, 'Next: how you sign.', answer)}
        <Trouble
          rows={[
            [
              'I voted and changed my mind',
              'Vote again. Your new vote replaces the old one, until the majority is reached.',
            ],
            [
              'There are more files for this version',
              'Each file needs its own vote. After one is decided, come back for the next.',
            ],
          ]}
        />
      </>,
      'Choose something else.',
    )
  }

  if (at === 3 && addr)
    return guide(
      'How do you sign?',
      <>
        {signer && signer !== addr && (
          <p className="notice">
            Another key signs for seat {seat}: <code>{signer}</code>. Your wallet must hold that key too.
          </p>
        )}
        <Choice
          legend="Where is your key?"
          value={how}
          onChange={setHow}
          options={[
            {
              value: 'wallet',
              title: 'In Pera or Lute',
              note: 'You approve it in the wallet. Quickest, also on a phone.',
            },
            {
              value: 'goal',
              title: 'In the goal wallet of my own node',
              note: 'You copy commands. The key never meets a web page.',
            },
            {
              value: 'falcon',
              title: 'In a Falcon key file',
              note: 'A post-quantum key made with algokey. You copy commands.',
            },
          ]}
        />
        {how === 'wallet' && (
          <p className="notice">
            Know the risk: if someone changed this page, it could ask your wallet to sign another vote. The next step
            shows how to check this in your wallet. If you can use goal, it is safer.
          </p>
        )}
        {next(
          how !== 'wallet' && !signer,
          how === 'wallet' ? 'Nothing is signed yet.' : 'Nothing is sent. You run the commands yourself.',
        )}
        <Trouble
          rows={[
            [
              'My key was lost or stolen',
              `Tell the other governors now. ${majority} of them can replace your seat. If it was stolen, any one of them can stop new installations.`,
            ],
          ]}
        />
      </>,
      'Change your answer.',
    )

  if (at === 4 && addr && action)
    return guide(
      how === 'wallet'
        ? `${titles[action.a.method]}: sign in your wallet`
        : `${titles[action.a.method]}: run this on your computer`,
      <SignStep
        key={how}
        {...{
          action: action.a,
          since: action.since,
          addr,
          signer: signer ?? addr,
          how,
          seat: seat ?? 0,
          onDone: finish,
        }}
      />,
      'Change how you sign. Nothing is sent.',
    )

  const t = after?.tally
  const m = action?.a.method ?? ''
  const result: Record<string, [string, string]> = {
    checkIn: ['Your seat is active', `The others now see that seat ${seat} can sign.`],
    approveRelease: [
      after?.decided ? 'This file is approved' : 'Your vote counts',
      after?.decided
        ? 'Your vote decided it. Validators can book this version now.'
        : t
          ? `${t.approvals} of the ${t.needed} votes needed are in.`
          : 'It is on-chain.',
    ],
    reject: [
      'Your vote against counts',
      t ? `The file now needs ${t.needed} votes and has ${t.approvals}.` : 'It is on-chain.',
    ],
    hold: [
      `You have ${hoursText(num(state, 'holdRounds') ?? 0n)}`,
      'Nobody else can approve this file until then. Come back to vote: your own approval ends the wait.',
    ],
    pause: [
      'New installations are stopped',
      `Tell the other governors why. ${majority} of them must vote to start again.`,
    ],
  }
  const [heading, line] = result[m] ?? ['Done', '']
  return guide(
    heading,
    <>
      <p className="ok">{line}</p>
      <div className="acts">
        <Act primary label="Do something else" note="Same seat, another task." onClick={() => again(null)} />
        <Act label="Back to Governance" note="Shows every seat and vote." onClick={onClose} />
      </div>
      <Trouble
        title="Your next duties"
        rows={[
          [
            'A new version is proposed',
            `Check it soon. Validators cannot install it before ${majority} of you approve.`,
          ],
          ['Nothing to vote on for a week', 'Check in, so your seat is not shown as quiet.'],
        ]}
      />
    </>,
  )
}

/** The values a governor compares before signing, in the form the wallet and goal print them. */
function Compare({ name, txns, addr }: { name: string; txns: algosdk.Transaction[]; addr: string }) {
  const pay = txns.length > 1 ? txns[0]?.payment : undefined
  const rows: Pair[] = [
    ['Application', <code key="a">{cfg.appId}</code>],
    ['Sender', <code key="s">{addr}</code>],
    ...shown(name, txns).map(
      (x): Pair => [
        x.label,
        <span key={x.label}>
          {x.text && <>{x.text} · </>}
          <code>{x.raw}</code>
        </span>,
      ],
    ),
  ]
  if (pay) rows.push(['Payment', `${Number(pay.amount) / 1e6} ALGO to the gate account ${pay.receiver}`])
  return <Facts rows={rows} />
}

function SignStep({
  action,
  since,
  addr,
  signer,
  how,
  seat,
  onDone,
}: {
  action: Action
  since: bigint
  addr: string
  signer: string
  how: How
  seat: number
  onDone: () => Promise<void>
}) {
  const [txns, setTxns] = useState<algosdk.Transaction[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const build = useCallback(async () => {
    const r = await review(action, addr)
    setTxns(r.txns)
    const fee = r.txns.reduce((n, t) => n + Number(t.fee), 0) / 1e6
    return { ...r, plain: [['Network fees', `${fee} ALGO`]] as Pair[] }
  }, [action, addr])
  useEffect(() => {
    if (how !== 'wallet') build().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [build, how])
  // goal sends it, so the chain says when it arrived: every call of a seat stamps its last active round.
  useEffect(() => {
    if (!sent) return
    let timer: ReturnType<typeof setTimeout>
    let live = true
    const poll = async () => {
      const now = await readLive().catch(() => null)
      if (!live) return
      if ((now?.state.seen?.[seat] ?? 0n) > since) return void onDone()
      timer = setTimeout(poll, 3000)
    }
    void poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [sent, seat, since, onDone])

  const name = action.method
  const trouble = (
    <Trouble
      rows={[
        [
          '“stale governance sequence”',
          'Another decision came first, so the vote number changed. Start this guide again.',
        ],
        ['“should have been authorized by”', 'The wrong key signed. Go back one step.'],
        ['“release on hold”', 'Another governor asked for more time. Try again when it ends.'],
      ]}
    />
  )
  if (how === 'wallet')
    return (
      <>
        <p>
          Your wallet does not show at once what the call does. Before you approve, open the full transaction: in Pera
          tap the request, then <strong>Raw Transaction</strong>; in Lute press <strong>View raw</strong>.
        </p>
        <p>
          Compare it with this list. <code>apid</code> is the application and <code>apaa</code> holds the other values,
          in this order. If one differs, reject it and tell the other governors.
        </p>
        {txns && <Compare {...{ name, txns, addr }} />}
        <TxFlow build={build} file={name} onDone={() => void onDone()} />
        {trouble}
      </>
    )
  const lines = txns && commands(name, txns, signer, how)
  return (
    <>
      <p>Use a computer with a synchronized node of {cfg.label}. Linux or macOS.</p>
      {error && <p className="bad">This cannot be done now: {error}</p>}
      {!txns && !error && <p className="hint">Reading the chain…</p>}
      {txns && lines && (
        <>
          <h3>1. Write the request to a file</h3>
          <p className="hint">Nothing is signed or sent yet.</p>
          <Command text={lines[0]} />
          <h3>2. Read it before you sign</h3>
          <Command text="goal clerk inspect request.txn" />
          <p>Every value must be the same as here. If one differs, stop and tell the other governors.</p>
          <Compare {...{ name, txns, addr }} />
          <h3>3. Sign it and send it</h3>
          <Command text={lines[1]} />
          <div className="acts">
            <Act
              primary
              label="I sent it"
              note={sent ? 'Looking for your call in the chain…' : 'The page looks for your call in the chain.'}
              disabled={sent}
              onClick={() => setSent(true)}
            />
          </div>
        </>
      )}
      {trouble}
    </>
  )
}
