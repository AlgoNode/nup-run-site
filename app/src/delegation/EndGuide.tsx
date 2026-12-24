// Two shorter guides on the same request flow: end a permission (revoke a grant), and continue or refund a saved one.
import { useEffect, useState } from 'react'
import { address, hex, short } from '../chain'
import { cfg } from '../config'
import template from '../generated/escrow.teal?raw'
import { algod } from '../tx'
import { Act, Choice, FileAct, Guide, Trouble } from '../ui/Guide'
import { live, type Node, roundText } from '../validator/find'
import { box, prepare } from './escrow'
import { decodeGrant, keyOf, parse } from './request'
import { algo, chainTerms, errorText, PayStep, type Saved, SettleStep, useRequest } from './request-flow'

/** A revocation request for one live grant, paid by its owner (revoke-delegation). */
async function revocation(grant: string): Promise<Saved> {
  const record = await box(algod, cfg.registry, keyOf(grant))
  if (!record) throw new Error('this permission is not in the registry')
  const g = decodeGrant(record)
  const t = await chainTerms()
  if (!g.active || t.start >= g.expiry) throw new Error('this permission has already ended')
  if (t.version !== 2) throw new Error('ending a permission needs the current registry')
  const scope = hex(keyOf(grant))
  return prepare(algod, template, { ...t, owner: g.owner, delegate: g.owner, expiry: g.expiry, scope, kind: 1 })
}

export function EndGuide({
  node,
  round,
  onClose,
  onNext,
}: {
  node: Node
  round: number
  onClose: () => void
  onNext: (account: string, guide?: 'setup' | 'cancel') => void
}) {
  const grants = node.grants.filter((g) => g !== null && live(g, round)) as NonNullable<Node['grants'][number]>[]
  const [pick, setPick] = useState(grants[0] ? address(grants[0].id) : null)
  const [held, setHeld] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [req, setReq] = useState<Saved | null>(null)
  const progress = useRequest(req)
  const b = node.delegate
  useEffect(() => {
    if (b)
      algod
        .accountInformation(b)
        .exclude('all')
        .do()
        .then(
          (i) => setHeld(Number(i.amount)),
          () => {},
        )
  }, [b])
  const seen = progress.state?.state
  const at = !req ? 0 : seen === 'settled' ? 3 : seen === 'paid' ? 2 : 1
  const headings = [
    'Which permission should end?',
    'Prove it is you with one payment',
    'One more step: the key still works',
    'The permission has ended',
  ]
  return (
    <Guide
      title="End the permission"
      steps={['Permission', 'Pay', 'Finish', 'Done']}
      at={at}
      heading={headings[at] as string}
      onClose={onClose}
      onBack={
        at === 1 && progress.state?.state === 'waiting' && progress.state.balance === 0 ? () => setReq(null) : undefined
      }
      backNote="Drops this request. Only do this if you have not paid."
    >
      {at === 0 && (
        <>
          <p>
            Do this if the booking key is lost, if someone else may have it, or if you want a new one. You only need
            your validator account. Your node keeps running and your stake is not touched.
          </p>
          {grants.length ? (
            <Choice
              legend="Active permissions of this node"
              value={pick}
              onChange={setPick}
              options={grants.map((g) => ({
                value: address(g.id),
                title: `Given by ${short(g.owner, 8)}`,
                note: `Lets ${short(g.delegate, 8)} book until ${roundText(g.expiry, round)}.`,
              }))}
            />
          ) : (
            <p className="notice">This node has no active permission.</p>
          )}
          {grants.length > 1 && (
            <p className="hint">
              A booking needs all of them, so ending one already stops new bookings. End all of them if the key was
              stolen.
            </p>
          )}
          <Trouble
            title="Before you do"
            rows={[
              [
                `ALGO on the booking key${held === null ? '' : `: ${algo(held)}`}`,
                'If you still have the key, move the ALGO out with your wallet. Your validator account cannot get it back for you.',
              ],
              [
                'An upgrade is already booked',
                'Your node will ignore that booking. Cancel it too, with your validator account, to free its time and get the deposit back.',
              ],
              ['Can I undo it?', 'No. To book again, you set up a new permission and pay for it again.'],
            ]}
          />
          {error && <p className="bad">{error}</p>}
          <div className="acts">
            <Act
              primary
              label="Continue"
              note="Prepares the payment. Nothing is sent, and the key still works."
              disabled={!pick || busy}
              onClick={() => {
                setBusy(true)
                setError(null)
                revocation(pick as string)
                  .then(setReq)
                  .catch((e: unknown) => setError(errorText(e)))
                  .finally(() => setBusy(false))
              }}
            />
          </div>
        </>
      )}
      {at === 1 && req && (
        <>
          <p>As in setup, one exact payment from your validator account proves that you, the owner, want this.</p>
          <PayStep key={req.escrow} req={req} progress={progress} />
        </>
      )}
      {at === 2 && req && <SettleStep req={req} progress={progress} />}
      {at === 3 && req && (
        <>
          <p className="ok">The contract now refuses this permission.</p>
          <p>Your node stays on its current version until you set up a new key and book again.</p>
          <div className="acts">
            {node.permit && (
              <Act
                primary
                label="Cancel the booking"
                note="An upgrade is still booked. This frees its time and returns the deposit."
                onClick={() => onNext(req.owner, 'cancel')}
              />
            )}
            <Act
              label="Set up a new key"
              note="Starts setup from the beginning."
              onClick={() => onNext(req.owner, 'setup')}
            />
            <Act label="Show my node" note="What the chain says about it now." onClick={() => onNext(req.owner)} />
          </div>
        </>
      )}
    </Guide>
  )
}

export function ResumeGuide({ onClose, onNext }: { onClose: () => void; onNext: (account: string) => void }) {
  const [req, setReq] = useState<Saved | null>(null)
  const [error, setError] = useState<string | null>(null)
  const progress = useRequest(req)
  const seen = progress.state?.state
  const at = !req ? 0 : seen === 'settled' ? 2 : 1
  const heading = !req
    ? 'Open the request file'
    : !seen
      ? 'Checking where it stopped'
      : seen === 'settled'
        ? req.kind
          ? 'The permission has ended'
          : 'The permission is active'
        : seen === 'paid'
          ? 'Paid, but not finished'
          : seen === 'ended'
            ? 'This request is over'
            : 'Not paid yet'
  return (
    <Guide
      title="Continue a saved request"
      steps={['File', 'Finish', 'Done']}
      at={at}
      heading={heading}
      onClose={onClose}
      onBack={at === 1 ? () => setReq(null) : undefined}
      backNote="Lets you open another file. Nothing is lost."
    >
      {at === 0 && (
        <>
          <p>
            Use this if you stopped in the middle of setting up or ending a permission: the browser closed, or you ran
            out of time. The file you saved before paying tells this page what to look for. A file saved by NodeUp on
            your node works too.
          </p>
          {error && <p className="bad">{error}</p>}
          <div className="acts">
            <FileAct
              label="Open request file"
              note="Reads it in this browser. Its name starts with delegation- or revoke-, or contains .delegation-."
              accept="application/json,.json"
              onFile={(f) => {
                setError(null)
                f.text()
                  .then((t) => {
                    const r = parse(t)
                    if (!r.escrow) throw new Error('the request has no payment address')
                    setReq(r as Saved)
                  })
                  .catch((e: unknown) => setError(errorText(e)))
              }}
            />
          </div>
          <Trouble
            title="What can happen next"
            rows={[
              ['You have not paid', 'You can still pay, if there is time left.'],
              ['You paid and there is time left', 'You finish it. You do not pay again.'],
              ['You paid and the time ran out', 'You get the money back, less 0.001 ALGO.'],
            ]}
          />
        </>
      )}
      {at === 1 &&
        req &&
        (!seen ? (
          <p className={progress.error ? 'bad' : 'hint'}>{progress.error ?? 'Reading the chain…'}</p>
        ) : seen === 'paid' ? (
          <SettleStep req={req} progress={progress} />
        ) : (
          <PayStep key={req.escrow} req={req} progress={progress} />
        ))}
      {at === 2 && req && (
        <>
          <p className="ok">Nothing more to do for this request.</p>
          <div className="acts">
            <Act
              primary
              label="Show my node"
              note="From there you can book an upgrade or end a permission."
              onClick={() => onNext(req.owner)}
            />
          </div>
        </>
      )}
    </Guide>
  )
}
