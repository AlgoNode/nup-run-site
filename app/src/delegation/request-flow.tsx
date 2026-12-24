// One delegation request on its way: pay the escrow, watch for the payment, then settle it with the payment's proof,
// or refund it after the deadline. Setup, "End the permission" and "Continue a saved request" all use it.
import { useCallback, useEffect, useState } from 'react'
import { toB64 } from '../chain'
import { cfg } from '../config'
import template from '../generated/escrow.teal?raw'
import { useSession } from '../session'
import { algod } from '../tx'
import { Act, Facts, Trouble } from '../ui/Guide'
import { TxFlow } from '../ui/TxFlow'
import { roundText } from '../validator/find'
import { qrSvg } from './delegate'
import { type Escrow, ownerPayment, paymentUri, refundTxn, settleGroup, verify, type Watch, watch } from './escrow'
import { type DelegationRequest, fileName, lastSettleRound, registryVersion, serialize, type Terms } from './request'

export type Saved = DelegationRequest & { escrow: string }

export const algo = (micro: number) => `${micro / 1e6} ALGO`
export const fmt = (n: number) => n.toLocaleString('en')
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const roundSeconds = 2.8
const minutes = (rounds: number) => Math.max(0, Math.floor((rounds * roundSeconds) / 60))

/** The live terms every new request needs: registry version, genesis, minimum fee and the current round. */
export async function chainTerms(): Promise<Pick<Terms, 'version' | 'genesis' | 'minFee' | 'start' | 'registry'>> {
  const [app, sp, status] = await Promise.all([
    algod.getApplicationByID(cfg.registry).do(),
    algod.getTransactionParams().do(),
    algod.status().do(),
  ])
  const p = app.params
  if (!p) throw new Error(`delegation registry ${cfg.registry} not found`)
  return {
    version: registryVersion(p.approvalProgram, p.clearStateProgram),
    genesis: toB64(sp.genesisHash ?? new Uint8Array()),
    minFee: Number(sp.minFee),
    start: Number(status.lastRound),
    registry: cfg.registry,
  }
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export interface Progress {
  state: Watch | null
  escrow: Escrow | null
  error: string | null
  recheck: () => void
}

/** Follows a request on chain until it settles or its deadline passes. */
export function useRequest(req: Saved | null): Progress {
  const [state, setState] = useState<Watch | null>(null)
  const [escrow, setEscrow] = useState<Escrow | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  const recheck = useCallback(() => setAgain((n) => n + 1), [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` restarts the watch after a submit
  useEffect(() => {
    if (!req) {
      setState(null)
      setEscrow(null)
      setError(null)
      return
    }
    let live = true
    let cursor = req.start
    let timer: ReturnType<typeof setTimeout> | undefined
    let e: Escrow | null = null
    let last: Watch | null = null
    const poll = async () => {
      try {
        if (!e) {
          const sp = await algod.getTransactionParams().do()
          if (req.genesis !== toB64(sp.genesisHash ?? new Uint8Array()) || req.registry !== cfg.registry)
            throw new Error(`this request is for another network or registry (${req.registry})`)
          e = await verify(algod, template, req)
          if (live) setEscrow(e)
        }
        const w = await watch(algod, req, cursor)
        if (!live) return
        // A found payment stays the same state (the settle flow keeps its build) until it settles or runs late.
        const same =
          (w.state === 'paid' && last?.state === 'paid' && last.funding.txid === w.funding.txid) ||
          (w.state === 'unprovable' && last?.state === 'unprovable')
        if (!same) setState(w)
        last = w
        setError(null)
        if (w.state === 'waiting') cursor = w.cursor
        if (w.state === 'paid') cursor = w.funding.round
        // Unprovable stays watched for new blocks until the refund opens.
        if (w.state === 'unprovable') cursor = w.tip + 1
        if (w.state !== 'settled' && w.state !== 'ended') timer = setTimeout(poll, w.state === 'waiting' ? 4000 : 8000)
      } catch (err) {
        if (!live) return
        setError(errorText(err))
        timer = setTimeout(poll, 8000)
      }
    }
    void poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [req, again])
  return { state, escrow, error, recheck }
}

export const saveNote = 'Public data, no keys in it. Keep it: with it you can finish later or get the money back.'
export const saveRequest = (req: Saved) => download(fileName(req), serialize(req))

/** The payment from the validator account, or the refund once the deadline has passed. */
export function PayStep({ req, progress }: { req: Saved; progress: Progress }) {
  const { state, escrow, error } = progress
  const session = useSession()
  const [saved, setSaved] = useState(false)
  const [qr, setQr] = useState<string | null>(null)
  const [returned, setReturned] = useState(false)
  const ending = req.kind === 1
  const settleBy = lastSettleRound(req)
  const pay = useCallback(
    async () => ({
      txns: [ownerPayment(req, await algod.getTransactionParams().do())],
      summary: [
        ['Payment', `${algo(req.amount)} from ${req.owner} to the one-time address ${req.escrow}`],
        ['Note', 'empty (standalone payment)'],
      ] as [string, string][],
      plain: [['Your wallet will show', `one payment of ${algo(req.amount)}, nothing else`]] as [string, string][],
    }),
    [req],
  )
  const refund = useCallback(async () => {
    if (!escrow) throw new Error('escrow not compiled')
    const r = await refundTxn(algod, req, escrow)
    if (r.balance === 0) throw new Error('there is no money left to return')
    return {
      txns: r.txns,
      mine: [],
      presigned: r.signed,
      summary: [
        ['Refund', `${algo(r.balance)}, less one network fee, to ${req.owner}`],
        ['From', req.escrow],
      ] as [string, string][],
    }
  }, [req, escrow])

  if (state?.state === 'ended')
    return (
      <>
        <p className={returned ? 'ok' : 'notice'}>
          {returned
            ? 'The money is back in your validator account. You can delete the request file.'
            : state.refund
              ? 'The time to finish this request has run out. If you paid, you can get the money back now.'
              : 'This request is finished: its permission was used up, ended or has expired.'}
        </p>
        {state.refund && escrow && (
          <TxFlow
            file={`refund-${req.escrow}`}
            build={refund}
            onDone={() => setReturned(true)}
            submitAs={{
              label: 'Return the money',
              note: 'Sends everything back to your validator account, less a 0.001 ALGO fee. No wallet is needed.',
            }}
          />
        )}
      </>
    )
  if (state?.state === 'unprovable')
    return (
      <p className="notice">
        Money arrived, but not as the exact payment asked for, so it cannot be used. Keep the request file. From round{' '}
        {fmt(settleBy + 1)} you can return the money to {req.owner} with "Continue a saved request".
      </p>
    )
  const left = state?.state === 'waiting' ? minutes(settleBy - state.tip) : null
  return (
    <>
      <Facts
        rows={[
          [
            'You pay',
            <>
              <strong>{algo(req.amount)}</strong> plus the network fee, from <code>{req.owner}</code>
            </>,
          ],
          ...((ending
            ? [['Comes back', '0.1 ALGO when it is finished']]
            : [
                ['Goes to your booking key', `${algo(req.amount - 57300 - 16 * req.min_fee)}, for about 11 bookings`],
                ['Stays in the contract', '0.0573 ALGO, to store the permission. You do not get it back.'],
              ]) as [string, string][]),
          ['Finish within', left === null ? 'checking…' : `${left} minutes`],
        ]}
      />
      <div className="acts">
        <Act
          primary={!saved}
          label={saved ? 'Save the file again' : 'Save the request file'}
          note={`Do this before you pay. ${saveNote}`}
          onClick={() => {
            saveRequest(req)
            setSaved(true)
          }}
        />
      </div>
      {!saved && <p className="hint">The ways to pay appear here once the file is saved.</p>}
      {saved && (
        <>
          {session.address === req.owner ? (
            <TxFlow file={`pay-${req.escrow}`} build={pay} />
          ) : (
            <p className="hint">
              To pay from this page, connect <code>{req.owner}</code> with the wallet button at the top. Or pay by QR:
            </p>
          )}
          <div className="acts">
            <Act
              label={qr ? 'Hide payment QR' : 'Show payment QR'}
              note="For Pera on a phone. Select your validator account first, and leave the note empty."
              onClick={() => {
                if (qr) setQr(null)
                else void qrSvg(paymentUri(req)).then(setQr)
              }}
            />
          </div>
          {qr && (
            <>
              <img className="qr" src={qr} alt={`Payment of ${algo(req.amount)} to ${req.escrow}`} />
              <p className="hint">
                Or type it in: exactly {algo(req.amount)} to <code>{req.escrow}</code>
              </p>
            </>
          )}
        </>
      )}
      {error && <p className="bad">{error}</p>}
      {saved && state?.state === 'waiting' && (
        <p className="hint" role="status">
          {state.balance > 0
            ? 'Money arrived. Looking for the payment in the chain…'
            : 'Waiting for your payment. This page moves on by itself when it arrives…'}
        </p>
      )}
      <Trouble
        rows={[
          [
            'I stop after paying',
            'Choose "Continue a saved request" on the Validator page and open the file before the time runs out. After that you can only get the money back, less 0.001 ALGO.',
          ],
          [
            'I pay from the wrong account, or another amount',
            `The payment cannot be used. Money sent to that address can only go to ${req.owner}, even if another account paid it.`,
          ],
          [
            'I lose the file',
            ending
              ? 'If the page is still open, save it again. Without it you cannot finish this request or get the 0.1317 ALGO back.'
              : 'You can still end an active permission without it. But you cannot finish or refund a payment that was never activated.',
          ],
        ]}
      />
    </>
  )
}

/** The payment is in the chain: hand its proof to the registry. */
export function SettleStep({ req, progress }: { req: Saved; progress: Progress }) {
  const { state, escrow, error, recheck } = progress
  const funding = state?.state === 'paid' ? state.funding : null
  const ending = req.kind === 1
  const build = useCallback(async () => {
    if (!escrow || !funding) throw new Error('payment not found yet')
    const g = await settleGroup(algod, req, escrow, funding)
    return {
      txns: g.txns,
      mine: [],
      presigned: g.signed,
      summary: [
        ['Proof', `payment ${funding.txid} in round ${fmt(funding.round)}`],
        ['Transactions', `storage deposit, registry settle call, rest to ${req.delegate}`],
        ['One-time address', req.escrow],
      ] as [string, string][],
      plain: (ending
        ? [['Ends the permission of', 'your booking key, for this node']]
        : [
            ['Who may book', <code key="b">{req.delegate}</code>],
            ['For the account', <code key="a">{req.owner}</code>],
            ['Until', roundText(req.expiry, funding.round)],
          ]) as [string, React.ReactNode][],
    }
  }, [req, escrow, funding, ending])
  return (
    <>
      <p className="ok">Your payment was found{funding && ` in round ${fmt(funding.round)}`}.</p>
      <p>
        {ending
          ? 'The booking key still works. The contract has not seen your payment yet: this step shows it the proof and ends the permission.'
          : 'The contract does not know about your payment yet. This step shows it the proof and records your permission.'}
      </p>
      {error && <p className="bad">{error}</p>}
      <TxFlow
        file={`settle-${req.escrow}`}
        build={build}
        submitAs={
          ending
            ? {
                label: 'End permission now',
                note: 'Records it on-chain. No wallet is needed: you proved it by paying.',
              }
            : { label: 'Activate', note: 'Records it on-chain. No wallet is needed: you proved it by paying.' }
        }
        onDone={recheck}
      />
      <Trouble
        rows={[
          ['It fails', 'Press "Test again", then try once more. You do not pay a second time.'],
          [
            `I wait past round ${fmt(lastSettleRound(req))}`,
            `${ending ? 'The permission stays active.' : 'The permission is not created.'} Open the request file with "Continue a saved request" to get your money back, less 0.001 ALGO.`,
          ],
        ]}
      />
    </>
  )
}
