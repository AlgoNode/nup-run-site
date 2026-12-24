// Setup: a booking key (the delegate B), the node it is for, the owner's payment and its settlement.
import { useCallback, useEffect, useRef, useState } from 'react'
import { address, fromHex, short } from '../chain'
import { cfg } from '../config'
import template from '../generated/escrow.teal?raw'
import { useSession } from '../session'
import { algod } from '../tx'
import { Act, Choice, Facts, Guide, HowItWorks, Trouble } from '../ui/Guide'
import { findNodes, live, readChain } from '../validator/find'
import { retiValidatorKey } from '../validator/layout'
import { liveSource } from '../validator/source'
import { type NewDelegate, newDelegate } from './delegate'
import { box, prepare } from './escrow'
import { KeyQr } from './KeyQr'
import { fileName, keyOf, nativeScope, quote, retiNode } from './request'
import {
  algo,
  chainTerms,
  errorText,
  PayStep,
  roundSeconds,
  type Saved,
  SettleStep,
  saveRequest,
  useRequest,
} from './request-flow'

type Step = 'how' | 'key' | 'save' | 'check' | 'node' | 'pay' | 'activate' | 'done'
const names: Record<Step, string> = {
  how: 'How it works',
  key: 'Booking key',
  save: 'Save the key',
  check: 'Check it',
  node: 'Your node',
  pay: 'Pay',
  activate: 'Activate',
  done: 'Done',
}
const headings: Record<Step, string> = {
  how: 'What you are about to set up',
  key: 'Why you need a separate account',
  save: 'Save the key, or you lose the account',
  check: 'Make sure you can open the account',
  node: 'Which node is this permission for?',
  pay: 'Give the permission with one payment',
  activate: 'Switch the permission on',
  done: 'Your booking key is active',
}
const terms = { half: 0.5, year: 1, two: 2 }
const termText = { half: '6 months', year: '1 year', two: '2 years' }

export default function SetupGuide({
  owner,
  onClose,
  onNext,
}: {
  owner?: string
  onClose: () => void
  /** Setup is done: find this account's node again, and open a guide for it. */
  /** `query` finds the node just set up: its booking key, or its Réti validator number. */
  onNext: (query: string, guide: 'book' | 'auto' | undefined, at: { delegate: string; node?: number }) => void
}) {
  const session = useSession()
  const [step, setStep] = useState<Step>('how')
  const [kind, setKind] = useState<'new' | 'own'>('new')
  const [own, setOwn] = useState('')
  const key = useRef<NewDelegate | null>(null)
  const [fresh, setFresh] = useState<string | null>(null)
  const [shown, setShown] = useState(false)
  const [copied, setCopied] = useState(false)
  const [clip, setClip] = useState<string | null>(null)
  const [typed, setTyped] = useState('')
  const [a, setA] = useState(owner ?? session.address ?? '')
  const [node, setNode] = useState<'native' | 'reti'>('native')
  const [others, setOthers] = useState('')
  const [reti, setReti] = useState({ validator: '', node: '1' })
  const [term, setTerm] = useState<keyof typeof terms>('year')
  const [duplicate, setDuplicate] = useState(false)
  const [offline, setOffline] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [req, setReq] = useState<Saved | null>(null)
  const [paid, setPaid] = useState<string[]>([])
  const progress = useRequest(req)

  const wipe = useCallback(() => {
    key.current?.wipe()
    key.current = null
    setShown(false)
  }, [])
  useEffect(() => wipe, [wipe])
  const words = useCallback(() => key.current?.words() ?? '', [])

  const ownKey = own.trim()
  let ownOk = false
  try {
    ownOk = address(keyOf(ownKey)) === ownKey
  } catch {}
  const b = kind === 'new' ? fresh : ownOk ? ownKey : null

  // The chain decides the last steps: a payment seen opens Activate, a recorded permission opens Done.
  const seen = progress.state?.state
  const at: Step = !req ? step : seen === 'settled' ? 'done' : seen === 'paid' ? 'activate' : 'pay'
  useEffect(() => {
    if (req && at === 'done') setPaid((p) => (p.includes(req.owner) ? p : [...p, req.owner]))
  }, [req, at])
  const order = (Object.keys(names) as Step[]).filter((s) => kind === 'new' || (s !== 'save' && s !== 'check'))

  const members = [...new Set([a, ...others.split(/[\s,]+/).filter(Boolean)])]
  const remaining = node === 'native' ? members.filter((m) => !paid.includes(m)) : []

  const create = async () => {
    setError(null)
    setBusy('Checking the accounts')
    try {
      if (!b) throw new Error('go back and choose a booking key first')
      for (const m of node === 'native' ? members : [a]) keyOf(m)
      if (a === b) throw new Error('the booking key and the validator account must be two different accounts')
      const t = await chainTerms()
      let scope: string
      if (node === 'native') scope = nativeScope(cfg.appId, members)
      else {
        const v = Number(reti.validator)
        if (!Number.isInteger(v) || v < 1) throw new Error('enter the Réti validator number')
        const record = await box(algod, cfg.reti, retiValidatorKey(v))
        if (!record) throw new Error(`Réti validator ${v} not found`)
        const n = retiNode(cfg.appId, v, Number(reti.node), record)
        if (n.owner !== a) throw new Error(`Réti validator ${v} is owned by ${n.owner}; that account has to pay`)
        scope = n.scope
      }
      const account = await algod.accountInformation(a).exclude('all').do()
      const need = quote(0, t.minFee) + t.minFee
      const free = Number(account.amount) - Number(account.minBalance)
      if (free < need)
        throw new Error(`this account can spend ${algo(Math.max(0, free))}, but the payment needs ${algo(need)}`)
      const isOffline = node === 'native' && account.status !== 'Online'
      if (!duplicate && !offline) {
        const src = liveSource()
        const chain = await readChain(src, cfg.appId)
        const bytes = fromHex(scope).toString()
        const active = (await findNodes(src, chain, a)).some((n) =>
          n.grants.some((g) => g && g.owner === a && g.scope.toString() === bytes && live(g, chain.gate.round)),
        )
        setDuplicate(active)
        setOffline(isOffline)
        if (active || isOffline) return
      }
      setBusy('Preparing the payment')
      const expiry = t.start + Math.round((terms[term] * 365 * 86_400) / roundSeconds)
      setReq(await prepare(algod, template, { ...t, owner: a, delegate: b, expiry, scope, kind: 0 }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }
  const leave = (r: Saved, guide?: 'book' | 'auto') =>
    node === 'reti'
      ? onNext(String(Number(reti.validator)), guide, { delegate: r.delegate, node: Number(reti.node) })
      : onNext(r.delegate, guide, { delegate: r.delegate })
  const edited = () => {
    setDuplicate(false)
    setOffline(false)
    setError(null)
  }

  const back: Partial<Record<Step, [() => void, string?]>> = {
    key: [() => setStep('how')],
    save: [
      () => {
        wipe()
        setFresh(null)
        setStep('key')
      },
      'Throws this key away. You choose again and get a new one.',
    ],
    check: [
      () => {
        setFresh(null)
        setTyped('')
        setStep('key')
      },
      'The key was erased, so going back means creating a new one.',
    ],
    node: [() => setStep(kind === 'new' ? 'check' : 'key')],
    pay:
      seen === 'waiting' && progress.state?.state === 'waiting' && progress.state.balance === 0
        ? [() => setReq(null), 'Drops this request so you can change it. Only do this if you have not paid.']
        : undefined,
  }
  const [onBack, backNote] = back[at] ?? []

  return (
    <Guide
      title="Set up upgrades"
      steps={order.map((s) => names[s])}
      at={order.indexOf(at)}
      heading={headings[at]}
      onClose={onClose}
      onBack={onBack}
      backNote={backNote}
    >
      {at === 'how' && (
        <>
          <p>
            Your validator runs Algorand software that needs regular updates. NodeUp installs them for you, but only
            when you say so. This guide creates a small account that says "yes, at this time" for you, and gives it
            permission for one node.
          </p>
          <HowItWorks />
          <p className="notice">
            <strong>Did you install NodeUp with its installer?</strong> It already did this for you: it showed you 25
            words and asked for a payment. Then you do not need this guide. Leave it and use "Find my node" instead, or
            you pay twice. Use this guide to replace a key you lost, or after a permission ended.
          </p>
          <h3>Who does what</h3>
          <Facts
            rows={[
              [
                'Your validator account',
                'Holds your ALGO. It gives the permission once, with a normal payment, and can take it back.',
              ],
              ['Your booking key', 'A small separate account. It books and cancels upgrades for this one node.'],
              [
                'Your node',
                'Runs NodeUp, which does the installing. It never needs the key of your validator account.',
              ],
            ]}
          />
          <h3>What you need</h3>
          <Facts
            rows={[
              ['NodeUp on your node', 'This page does not install it. The Install page does.'],
              ['A wallet on your phone', 'Pera, for example. It will hold the new booking key.'],
              ['About 3.29 ALGO', 'Paid by your validator account. Most of it is the budget for future bookings.'],
            ]}
          />
          <Trouble
            title="Risks to know first"
            rows={[
              ['Your node restarts', 'It is offline for a short time during each upgrade and does not vote then.'],
              [
                'You rely on the governors',
                'They approve the versions. Your node still accepts only official Algorand releases that are newer than its own.',
              ],
              [
                'The rules can change',
                'The governors can upgrade the contract itself. Such a change is public for at least 15 minutes before it can take effect.',
              ],
            ]}
          />
          <div className="acts">
            <Act
              primary
              label="I understand, start"
              note="Nothing is created or paid yet."
              onClick={() => setStep('key')}
            />
          </div>
        </>
      )}
      {at === 'key' && (
        <>
          <p>
            You sign something for every upgrade. If you did that with your validator account, you would open the
            account that holds your stake each time. So you use a second account that holds only a few ALGO. NodeUp's
            documents call it the <strong>delegate</strong>, or B.
          </p>
          <div className="two">
            <div>
              <h3 className="ok">This account can</h3>
              <ul>
                <li>book, move and cancel upgrades for this one node</li>
                <li>turn automatic upgrades on or off</li>
                <li>spend the few ALGO on it</li>
              </ul>
            </div>
            <div>
              <h3 className="bad">This account can't</h3>
              <ul>
                <li>touch the ALGO in your validator account</li>
                <li>make your node install unofficial software</li>
                <li>do anything for your other nodes</li>
              </ul>
            </div>
          </div>
          <Choice
            legend="Which account do you want to use?"
            value={kind}
            onChange={setKind}
            options={[
              {
                value: 'new',
                title: 'Create a new account',
                note: 'Recommended. You use it only for this, so if it leaks, nothing else is affected.',
              },
              {
                value: 'own',
                title: 'Use an account I already have',
                note: 'For example the booking key of your other node. Choose one with little ALGO in it.',
              },
            ]}
          />
          {kind === 'own' && (
            <label className="field">
              Its address
              <input spellCheck={false} autoComplete="off" value={own} onChange={(e) => setOwn(e.target.value)} />
              {ownKey && !ownOk && <span className="bad">This is not a valid Algorand address.</span>}
              <span className="hint">You need its key for every booking. Do not use an exchange address.</span>
            </label>
          )}
          <Trouble
            title="Good to know"
            rows={[
              ['Is my stake at risk?', 'No. If this account is stolen, your validator account is not affected.'],
              ['Can I change my mind?', 'Yes. Your validator account can end the permission at any time.'],
            ]}
          />
          <div className="acts">
            <Act
              primary
              label={kind === 'new' ? 'Create the account' : 'Continue'}
              note={
                kind === 'new'
                  ? 'Makes the account in this browser only. Nothing is sent or paid.'
                  : 'Next you say which node it is for.'
              }
              disabled={kind === 'own' && !ownOk}
              onClick={() => {
                if (kind === 'own') return setStep('node')
                wipe()
                const d = newDelegate()
                key.current = d
                setFresh(d.address)
                setCopied(false)
                setClip(null)
                setTyped('')
                setStep('save')
              }}
            />
          </div>
        </>
      )}
      {at === 'save' && (
        <>
          <p>
            The new account exists only on this page. Its key is the one thing that opens it again.{' '}
            <strong>You need it for every upgrade you book</strong>, so put it in your wallet now.
          </p>
          <p>
            In Pera, choose <strong>Recover an account → Algo25 → Scan QR code</strong>, then scan this:
          </p>
          <KeyQr words={words} />
          <div className="acts">
            <Act
              label={shown ? 'Hide 25 words' : 'Show 25 words'}
              note={
                shown
                  ? 'Takes the words off the screen again.'
                  : 'The same key as text. Write it on paper: it is your backup if you lose your phone.'
              }
              onClick={() => setShown((s) => !s)}
            />
            {shown && (
              <ol className="words">
                {words()
                  .split(' ')
                  .map((w, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the words are positional
                    <li key={i}>{w}</li>
                  ))}
              </ol>
            )}
            <Act
              label={copied ? 'Copied: copy again' : 'Copy 25 words'}
              note={
                copied
                  ? 'Paste them into your password manager now. Other apps can read the clipboard until you continue.'
                  : 'For a password manager. Copies the words without showing them.'
              }
              onClick={() => {
                navigator.clipboard.writeText(words()).then(
                  () => {
                    setCopied(true)
                    setClip(null)
                  },
                  () => setClip('The browser did not allow copying. Show the words and write them down.'),
                )
              }}
            />
          </div>
          {clip && <p className="bad">{clip}</p>}
          <p className="notice">
            The QR and the words are the key itself. Show them only when nobody is watching and you are not sharing your
            screen. Nobody from NodeUp will ever ask you for them.
          </p>
          <Trouble
            rows={[
              [
                'I lose this key later',
                'Your stake is safe and your node keeps running, but you can no longer book with this key. You end its permission with your validator account and set up a new one. The ALGO left on the lost account, up to about 3.2, is gone.',
              ],
              [
                'Someone else gets it',
                'They can start an approved upgrade at a bad time, cancel yours, and spend its ALGO. They cannot reach your stake. End the permission right away.',
              ],
              ['I close this page now', 'This key is gone, but you have not paid anything. Start again.'],
            ]}
          />
          <div className="acts">
            <Act
              primary
              label="I've saved it"
              note="Erases the key from this page. It can never be shown again."
              onClick={() => {
                wipe()
                if (copied)
                  navigator.clipboard.writeText(' ').then(
                    () => setClip('The words were removed from the clipboard.'),
                    () => setClip('The words may still be on your clipboard. Copy something else to replace them.'),
                  )
                setStep('check')
              }}
            />
          </div>
        </>
      )}
      {at === 'check' && (
        <>
          {clip && <p className="hint">{clip}</p>}
          <p>
            Soon you send ALGO to this account. If its key did not reach your wallet, that ALGO would be lost. So check
            first that your wallet really opens it.
          </p>
          <label className="field">
            In your wallet, open the new account, copy its address and paste it here
            <input spellCheck={false} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            {typed.trim() && typed.trim() !== fresh && <span className="bad">This is a different account.</span>}
            {fresh && typed.trim() === fresh && <span className="ok">It matches. Your wallet has the key.</span>}
          </label>
          <Trouble
            rows={[
              [
                'It does not match',
                'You may have copied another account. If it is the right one and still differs, do not continue: go back and create a new key. You have not paid anything.',
              ],
            ]}
          />
          <div className="acts">
            <Act
              primary
              label="Continue"
              note="Works once the address matches."
              disabled={!fresh || typed.trim() !== fresh}
              onClick={() => setStep('node')}
            />
          </div>
        </>
      )}
      {at === 'node' && (
        <>
          <p>The permission covers one node only. The booking key cannot use it for any other machine or account.</p>
          <Choice
            legend="What kind of node is it?"
            value={node}
            onChange={(v) => {
              setNode(v)
              edited()
            }}
            options={[
              { value: 'native', title: 'My own node', note: 'Your own accounts take part in consensus on it.' },
              { value: 'reti', title: 'Réti pool node', note: 'It runs staking pools of a Réti validator.' },
            ]}
          />
          <label className="field">
            {node === 'native' ? 'Your validator account' : 'The account that owns the Réti validator'}
            <input
              spellCheck={false}
              autoComplete="off"
              value={a}
              onChange={(e) => {
                setA(e.target.value.trim())
                edited()
              }}
            />
            <span className="hint">
              It gives the permission, pays, and gets any refund. Never use an exchange or shared wallet: others could
              make payments from it that give or end permissions.
            </span>
          </label>
          {node === 'native' ? (
            <label className="field">
              Other accounts that are online on this same node, one per line
              <textarea
                rows={2}
                spellCheck={false}
                value={others}
                onChange={(e) => {
                  setOthers(e.target.value)
                  edited()
                }}
              />
              <span className="hint">
                Leave it empty if there is only one. If there are more, each has to give the permission and pay for it.
              </span>
            </label>
          ) : (
            <div className="pair">
              <label className="field">
                Réti validator number
                <input
                  inputMode="numeric"
                  value={reti.validator}
                  onChange={(e) => {
                    setReti({ ...reti, validator: e.target.value })
                    edited()
                  }}
                />
              </label>
              <label className="field">
                Node number (1 to 8)
                <input
                  inputMode="numeric"
                  value={reti.node}
                  onChange={(e) => {
                    setReti({ ...reti, node: e.target.value })
                    edited()
                  }}
                />
              </label>
            </div>
          )}
          <Choice
            legend="How long should the permission last?"
            value={term}
            onChange={setTerm}
            options={[
              { value: 'half', title: '6 months', note: 'You set it up again, and pay again, more often.' },
              { value: 'year', title: '1 year', note: 'Recommended.' },
              { value: 'two', title: '2 years', note: 'Less work, but a stolen key works for longer if you miss it.' },
            ]}
          />
          <Trouble
            rows={[
              [
                'The permission runs out',
                'Your node keeps running its current version. You set up a new permission to book again.',
              ],
              [
                'I add or remove an account on the node later',
                'The permission no longer fits, and bookings stop working. Set it up again with the new list.',
              ],
            ]}
          />
          {duplicate && (
            <p className="notice">
              This node already has an active permission from this account. You only need another one if you lost its
              booking key. To see it, leave this guide and use "Find my node". To pay for a second one anyway, press
              Continue again.
            </p>
          )}
          {offline && (
            <p className="notice">
              This account is not online now, so it is not taking part in consensus. The permission works only if this
              account is online on that node. If that is what you plan, press Continue again.
            </p>
          )}
          {error && <p className="bad">{error}</p>}
          <div className="acts">
            <Act
              primary
              label="Continue"
              note="Checks the accounts and prepares the payment. Nothing is paid yet."
              disabled={!!busy || !a}
              onClick={() => void create()}
            />
          </div>
          {busy && <p className="hint">{busy}…</p>}
        </>
      )}
      {at === 'pay' && req && (
        <>
          <p>
            How does the contract know that you, the owner, agree? You send one exact payment from your validator
            account. Only you can do that, and you never have to give this page or your node the key.
          </p>
          <PayStep key={req.escrow} req={req} progress={progress} />
        </>
      )}
      {at === 'activate' && req && <SettleStep req={req} progress={progress} />}
      {at === 'done' && req && (
        <>
          <p className="ok">
            {short(req.delegate)} may now book upgrades for this node, for {termText[term]}.
          </p>
          {remaining.length > 0 ? (
            <>
              <p className="notice">
                Bookings do not work yet: {remaining.length} more account{remaining.length > 1 ? 's' : ''} on this node
                must give the same permission.
              </p>
              <div className="acts">
                <Act
                  primary
                  label={`Continue with ${short(remaining[0] as string)}`}
                  note="Same booking key, same node. That account pays for its own permission."
                  onClick={() => {
                    setOthers(members.filter((m) => m !== remaining[0]).join('\n'))
                    setA(remaining[0] as string)
                    edited()
                    setStep('node')
                    setReq(null)
                  }}
                />
              </div>
            </>
          ) : (
            <>
              <p>
                Nothing has been installed. Your node changes only after you book, or after you allow automatic
                upgrades.
              </p>
              <div className="acts">
                <Act
                  primary
                  label="Book an upgrade"
                  note="You choose the version and the time, each time."
                  onClick={() => leave(req, 'book')}
                />
                <Act
                  label="Automatic upgrades"
                  note="Approved versions may be booked without asking you."
                  onClick={() => leave(req, 'auto')}
                />
              </div>
            </>
          )}
          <div className="acts">
            <Act
              label="Save the request file"
              note="Keep it with your backups, in case you did not save it before."
              onClick={() => saveRequest(req)}
            />
            <Act label="Show my node" note="The permission and any booking." onClick={() => leave(req)} />
          </div>
          <Trouble
            title="Keep in mind"
            rows={[
              ['Keep the booking key safe', 'In your wallet, and its 25 words on paper.'],
              [
                'The installer asks me to pay again',
                <>
                  Do not pay. It knows this permission only from the request file. Copy the file to your node as{' '}
                  <code>/etc/nodely-updater/node.json.{fileName(req)}</code> (Windows:{' '}
                  <code>%ProgramData%\Nodely Updater\node.json.{fileName(req)}</code>), then run the installer again.
                </>,
              ],
              ['I want to stop', 'Your validator account can end the permission at any time on the Validator page.'],
            ]}
          />
        </>
      )}
    </Guide>
  )
}
