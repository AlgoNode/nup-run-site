// Delegation for validators: a new delegate B, the grant request and escrow, settle, revoke and refund
// (lib/delegation.sh in the browser). The Validator view mounts it lazily.
import { useCallback, useEffect, useRef, useState } from 'react'
import { cfg } from '../config'
import template from '../generated/escrow.teal?raw'
import { useSession } from '../session'
import { algod, concat, itob } from '../tx'
import { TxFlow } from '../ui/TxFlow'
import { type NewDelegate, newDelegate, qrSvg } from './delegate'
import {
  box,
  type Escrow,
  type Funding,
  ownerPayment,
  paymentUri,
  prepare,
  refundTxn,
  settleGroup,
  verify,
  type Watch,
  watch,
} from './escrow'
import {
  addressOf,
  type DelegationRequest,
  decodeGrant,
  fileName,
  fromHex,
  hexOf,
  keyOf,
  lastSettleRound,
  nativeScope,
  parse,
  registryVersion,
  retiNode,
  serialize,
  type Terms,
} from './request'

export interface DelegationProps {
  /** The validator's participating account, when the Validator view has found one. */
  owner?: string
  /** Optional: B's address once confirmed, and again when its grant settles (to book as B). */
  onDelegate?: (delegate: string) => void
}

type Saved = DelegationRequest & { escrow: string }
type Mode = 'new' | 'revoke' | 'import'

const YEAR = Math.round((365 * 86_400) / 2.8)
const algo = (micro: number) => `${(micro / 1e6).toFixed(6)} ALGO`
const fmt = (n: number) => n.toLocaleString('en')
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const tip = async () => Number((await algod.status().do()).lastRound)
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))

/** The live terms every new request needs: registry version, genesis, minimum fee and the current round. */
async function chainTerms(): Promise<Pick<Terms, 'version' | 'genesis' | 'minFee' | 'start' | 'registry'>> {
  const [app, sp, start] = await Promise.all([
    algod.getApplicationByID(cfg.registry).do(),
    algod.getTransactionParams().do(),
    tip(),
  ])
  const p = app.params
  if (!p) throw new Error(`delegation registry ${cfg.registry} not found`)
  return {
    version: registryVersion(p.approvalProgram, p.clearStateProgram),
    genesis: b64(sp.genesisHash ?? new Uint8Array()),
    minFee: Number(sp.minFee),
    start,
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

export default function Delegation({ owner, onDelegate: report }: DelegationProps) {
  // A stable callback, so a parent's inline handler does not restart the watch.
  const latest = useRef(report)
  latest.current = report
  const onDelegate = useCallback((b: string) => latest.current?.(b), [])
  const [mode, setMode] = useState<Mode>('new')
  const [req, setReq] = useState<Saved | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [target, setTarget] = useState('')
  const open = (m: Mode) => {
    setMode(m)
    setReq(null)
    setError(null)
  }
  const title = { new: 'New delegation', revoke: 'Revoke a grant', import: 'Saved request' }[mode]
  return (
    <section className="panel delegation">
      <h2>{title}</h2>
      <div className="actions">
        <button type="button" className="btn" aria-pressed={mode === 'new'} onClick={() => open('new')}>
          New delegation
        </button>
        <button
          type="button"
          className="btn"
          aria-pressed={mode === 'revoke'}
          onClick={() => {
            setTarget('')
            open('revoke')
          }}
        >
          Revoke a grant
        </button>
        <label className="btn">
          Import request file
          <input
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(ev) => {
              const f = ev.target.files?.[0]
              ev.target.value = ''
              if (!f) return
              open('import')
              f.text()
                .then((t) => {
                  const r = parse(t)
                  if (!r.escrow) throw new Error('the request has no escrow address')
                  setReq(r as Saved)
                })
                .catch((e: unknown) => setError(errorText(e)))
            }}
          />
        </label>
      </div>
      <p className="fine">
        Import a request saved here or by the CLI to resume it, settle it, revoke its grant or refund an unsettled
        payment.
      </p>
      {error && <p className="bad">{error}</p>}
      {mode === 'new' && !req && <NewGrant owner={owner} onDelegate={onDelegate} onRequest={setReq} />}
      {mode === 'revoke' && !req && <Revoke initial={target} onRequest={setReq} />}
      {req && (
        <Request
          req={req}
          onDelegate={onDelegate}
          onRevoke={() => {
            setTarget(req.escrow)
            open('revoke')
          }}
        />
      )}
    </section>
  )
}

/** Step 1: B, generated here (its words shown once for Pera) or an existing address. */
function DelegatePicker({ onChange }: { onChange: (b: string | null) => void }) {
  const [kind, setKind] = useState<'new' | 'existing' | null>(null)
  const key = useRef<NewDelegate | null>(null)
  const [b, setB] = useState<string | null>(null)
  const [shown, setShown] = useState<{ words: string[]; qr: string } | null>(null)
  const [spent, setSpent] = useState(false)
  const [typed, setTyped] = useState('')
  const wipe = useCallback(() => {
    key.current?.wipe()
    key.current = null
    setShown(null)
  }, [])
  useEffect(() => wipe, [wipe])
  const confirmed = kind === 'new' && !!b && spent && typed.trim() === b
  useEffect(() => {
    if (kind === 'new') onChange(confirmed ? b : null)
  }, [kind, confirmed, b, onChange])

  const generate = () => {
    wipe()
    const d = newDelegate()
    key.current = d
    setKind('new')
    setB(d.address)
    setSpent(false)
    setTyped('')
  }
  const reveal = async () => {
    const words = key.current?.words()
    if (words) setShown({ words: words.split(' '), qr: await qrSvg(words) })
  }
  return (
    <div className="step">
      <h3>1 · Delegate account B</h3>
      <div className="actions">
        <button type="button" className="btn" aria-pressed={kind === 'new'} onClick={generate}>
          Generate new
        </button>
        <button
          type="button"
          className="btn"
          aria-pressed={kind === 'existing'}
          onClick={() => {
            wipe()
            setKind('existing')
            setB(null)
            onChange(null)
          }}
        >
          Use existing address
        </button>
      </div>
      {kind === 'existing' && (
        <label className="field">
          Address of the wallet that will approve upgrades (B)
          <input
            spellCheck={false}
            onChange={(e) => {
              try {
                onChange(addressOf(keyOf(e.target.value.trim())))
              } catch {
                onChange(null)
              }
            }}
          />
        </label>
      )}
      {kind === 'new' && b && (
        <>
          <p>
            <code className="addr">{b}</code>
          </p>
          <p className="hint">In Pera: Recover an account → Algo25 → Scan QR Code. Then connect B here.</p>
          {shown ? (
            <div className="secret">
              <img className="qr" src={shown.qr} alt="QR of B's 25 recovery words for Pera" />
              <ol className="words">
                {shown.words.map((w, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the words are positional
                  <li key={i}>{w}</li>
                ))}
              </ol>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  wipe()
                  setSpent(true)
                }}
              >
                Imported: clear the words
              </button>
            </div>
          ) : spent ? (
            <p className="hint">The words are cleared from this page. Generate a new B if the import failed.</p>
          ) : (
            <button type="button" className="btn" onClick={() => void reveal()}>
              Show 25 words
            </button>
          )}
          <p className="fine">Shown once and never stored. Anyone who sees the words or QR can sign as B.</p>
          {spent && (
            <label className="field">
              Address Pera shows for the imported account
              <input spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
              {typed && !confirmed && <span className="bad">Does not match B.</span>}
              {confirmed && <span className="ok">B confirmed.</span>}
            </label>
          )}
        </>
      )}
    </div>
  )
}

/** Steps 1–2: B, owner A, the node's scope and expiry give the request and its escrow D. */
function NewGrant({ owner, onDelegate, onRequest }: DelegationProps & { onRequest: (r: Saved) => void }) {
  const session = useSession()
  const [b, setB] = useState<string | null>(null)
  const [a, setA] = useState(owner ?? session.address ?? '')
  const [node, setNode] = useState<'native' | 'reti'>('native')
  const [members, setMembers] = useState('')
  const [reti, setReti] = useState({ validator: '', node: '1' })
  const [expiry, setExpiry] = useState('')
  const [now, setNow] = useState<number | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    tip()
      .then((r) => {
        setNow(r)
        setExpiry((e) => e || String(r + YEAR))
      })
      .catch((e: unknown) => setError(errorText(e)))
  }, [])
  useEffect(() => {
    if (b) onDelegate?.(b)
  }, [b, onDelegate])

  const create = async () => {
    setError(null)
    setBusy('Reading the registry')
    try {
      keyOf(a)
      if (!b) throw new Error('choose B first')
      const t = await chainTerms()
      const last = Number(expiry)
      if (!Number.isInteger(last) || last <= t.start) throw new Error('the expiry must be a future round')
      let scope: string
      if (node === 'native') {
        const list = members.split(/\s+/).filter(Boolean)
        if (list.length && !list.includes(a)) throw new Error('owner A must be one of the participating accounts')
        scope = nativeScope(cfg.appId, list.length ? list : [a])
      } else {
        const v = Number(reti.validator)
        const record = await box(algod, cfg.reti, concat([Uint8Array.of(0x76), itob(v)]))
        if (!record) throw new Error(`Réti validator ${v} not found`)
        const n = retiNode(cfg.appId, v, Number(reti.node), record)
        if (n.owner !== a) throw new Error(`Réti validator ${v} is owned by ${n.owner}; that account pays as A`)
        scope = n.scope
      }
      setBusy('Compiling the escrow')
      onRequest(await prepare(algod, template, { ...t, owner: a, delegate: b, expiry: last, scope, kind: 0 }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <DelegatePicker onChange={setB} />
      <div className="step">
        <h3>2 · Owner A pays the grant</h3>
        <label className="field">
          Owner A: the participating account (sender and refund address)
          <input spellCheck={false} value={a} onChange={(e) => setA(e.target.value.trim())} />
        </label>
        <div className="actions">
          <button type="button" className="btn" aria-pressed={node === 'native'} onClick={() => setNode('native')}>
            Native node
          </button>
          <button type="button" className="btn" aria-pressed={node === 'reti'} onClick={() => setNode('reti')}>
            Réti node
          </button>
        </div>
        {node === 'native' ? (
          <label className="field">
            Every participating account with keys on this node, one per line (empty: A only). Each owner funds its own
            grant.
            <textarea rows={2} spellCheck={false} value={members} onChange={(e) => setMembers(e.target.value)} />
          </label>
        ) : (
          <div className="pair">
            <label className="field">
              Réti validator ID
              <input
                inputMode="numeric"
                value={reti.validator}
                onChange={(e) => setReti({ ...reti, validator: e.target.value })}
              />
            </label>
            <label className="field">
              Node number
              <input
                inputMode="numeric"
                value={reti.node}
                onChange={(e) => setReti({ ...reti, node: e.target.value })}
              />
            </label>
          </div>
        )}
        <label className="field">
          Last round of delegated authority{now ? ` (now ${fmt(now)}; about a year: ${fmt(now + YEAR)})` : ''}
          <input inputMode="numeric" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
        </label>
        <div className="actions">
          <button type="button" className="btn btn-primary" disabled={!b || !a || !!busy} onClick={() => void create()}>
            Create request
          </button>
        </div>
        {busy && <p className="hint">{busy}…</p>}
        {error && <p className="bad">{error}</p>}
      </div>
    </>
  )
}

/** Revoke: a revocation request for a live grant, paid by its owner A (revoke-delegation). */
function Revoke({ initial, onRequest }: { initial: string; onRequest: (r: Saved) => void }) {
  const [grant, setGrant] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => {
    setError(null)
    setBusy(true)
    try {
      const record = await box(algod, cfg.registry, keyOf(grant))
      if (!record) throw new Error('no grant with this escrow address in the registry')
      const g = decodeGrant(record)
      const t = await chainTerms()
      if (!g.active || t.start >= g.expiry) throw new Error('delegated authority has already ended')
      if (t.version !== 2) throw new Error('revocation needs the current registry')
      const scope = hexOf(keyOf(grant))
      onRequest(
        await prepare(algod, template, { ...t, owner: g.owner, delegate: g.owner, expiry: g.expiry, scope, kind: 1 }),
      )
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="step">
      <p className="hint">
        Only the owner A pays and signs; B's keys are not needed. The grant ends when this settles.
      </p>
      <label className="field">
        Grant ID (the grant's escrow address D)
        <input spellCheck={false} value={grant} onChange={(e) => setGrant(e.target.value.trim())} />
      </label>
      <div className="actions">
        <button type="button" className="btn btn-primary" disabled={!grant || busy} onClick={() => void go()}>
          Prepare revocation
        </button>
      </div>
      {error && <p className="bad">{error}</p>}
    </div>
  )
}

/** Steps 2–4 for one request: pay D, watch for the payment, settle with its proof, or refund after the deadline. */
function Request({
  req,
  onDelegate,
  onRevoke,
}: {
  req: Saved
  onDelegate?: (b: string) => void
  onRevoke: () => void
}) {
  const session = useSession()
  const [qr, setQr] = useState<string | null>(null)
  const [state, setState] = useState<Watch | null>(null)
  const [escrow, setEscrow] = useState<Escrow | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  const settleBy = lastSettleRound(req)
  const revoke = req.kind === 1

  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` restarts the watch after a submit
  useEffect(() => {
    let live = true
    let cursor = req.start
    let timer: ReturnType<typeof setTimeout> | undefined
    let e: Escrow | null = null
    let last: Watch | null = null
    const poll = async () => {
      try {
        if (!e) {
          const sp = await algod.getTransactionParams().do()
          if (req.genesis !== b64(sp.genesisHash ?? new Uint8Array()) || req.registry !== cfg.registry)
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
        if (w.state === 'settled' && !revoke) onDelegate?.(req.delegate)
      } catch (err) {
        if (!live) return
        setError(errorText(err))
        timer = setTimeout(poll, 8000)
      }
    }
    void poll()
    void qrSvg(paymentUri(req)).then((q) => live && setQr(q))
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [req, revoke, onDelegate, again])

  const pay = useCallback(
    async () => ({
      txns: [ownerPayment(req, await algod.getTransactionParams().do())],
      summary: [
        ['Payment', `${algo(req.amount)} from A to D`],
        ['Note', 'empty (standalone payment)'],
      ] as [string, string][],
    }),
    [req],
  )
  const refund = useCallback(async () => {
    if (!escrow) throw new Error('escrow not compiled')
    const r = await refundTxn(algod, req, escrow)
    if (r.balance === 0) throw new Error('D has zero balance; nothing to refund')
    return {
      txns: r.txns,
      mine: [],
      presigned: r.signed,
      summary: [['Refund', `D closes ${algo(r.balance)} to A, less one fee`]] as [string, string][],
    }
  }, [req, escrow])

  const facts: [string, string][] = [
    [revoke ? 'Owner A (pays, gets D back)' : 'Owner A (sender, refund address)', req.owner],
    revoke ? ['Revokes grant', addressOf(fromHex(req.scope))] : ['Delegate B', req.delegate],
    ['Escrow D', req.escrow],
    ['Amount', `${algo(req.amount)} (${fmt(req.amount)} microAlgos)`],
    [revoke ? 'Grant expiry' : 'Expiry', `round ${fmt(req.expiry)}`],
    ['Settle by', `round ${fmt(settleBy)}; refundable to A from round ${fmt(settleBy + 1)}`],
  ]
  return (
    <div className="step">
      <dl className="facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>
              <code>{v}</code>
            </dd>
          </div>
        ))}
      </dl>
      <div className="actions">
        <button type="button" className="btn" onClick={() => download(fileName(req), serialize(req))}>
          Save the request file
        </button>
      </div>
      <p className="fine">
        Public JSON, same format as the CLI. You need it to {revoke ? 'refund' : 'revoke or refund'}.
      </p>
      {error && <p className="bad">{error}</p>}
      {state?.state === 'waiting' && state.balance === 0 && (
        <>
          <p>
            {algo(req.amount)} to escrow D, from A with an empty note. Pay with a connected wallet or scan the Pera
            payment QR with A selected.
          </p>
          {qr && <img className="qr" src={qr} alt={`Pera payment of ${req.amount} microAlgos to ${req.escrow}`} />}
          {session.address === req.owner ? (
            <TxFlow file={`pay-${req.escrow}`} build={pay} />
          ) : (
            <p className="hint">Connect A in a wallet to pay from this page.</p>
          )}
        </>
      )}
      {state?.state === 'waiting' && (
        <p className="hint">
          {state.balance > 0 ? 'D is funded; finding the payment' : 'Watching for the payment'} (round {fmt(state.tip)}
          )…
        </p>
      )}
      {state?.state === 'unprovable' && (
        <p className="bad">
          D is funded but has no matching payment in the proof window. Keep the request and refund to A after round{' '}
          {fmt(settleBy)}.
        </p>
      )}
      {state?.state === 'paid' && escrow && (
        <>
          <h3>3 · Settle</h3>
          <p className="hint">
            Payment confirmed in round {fmt(state.funding.round)}. D signs the storage deposit, the registry call with
            the payment proof and its close to {revoke ? 'A' : 'B'}.
          </p>
          <Settle req={req} funding={state.funding} escrow={escrow} onDone={() => setAgain((n) => n + 1)} />
        </>
      )}
      {state?.state === 'settled' &&
        (revoke ? (
          <p className="ok">Revoked. The registry keeps the grant with its revoked flag.</p>
        ) : (
          <>
            <p className="ok">
              Grant active to round {fmt(req.expiry)}. B <code>{req.delegate}</code> can book upgrades.
            </p>
            <div className="actions">
              <button type="button" className="btn" onClick={onRevoke}>
                Revoke this grant
              </button>
            </div>
          </>
        ))}
      {state?.state === 'ended' && <p className="warn">{state.why}.</p>}
      {state?.state === 'ended' && state.refund && escrow && (
        <>
          <h3>Refund unsettled</h3>
          <TxFlow file={`refund-${req.escrow}`} build={refund} />
        </>
      )}
    </div>
  )
}

function Settle({
  req,
  funding,
  escrow,
  onDone,
}: {
  req: Saved
  funding: Funding
  escrow: Escrow
  onDone: () => void
}) {
  const build = useCallback(async () => {
    const g = await settleGroup(algod, req, escrow, funding)
    return {
      txns: g.txns,
      mine: [],
      presigned: g.signed,
      summary: [
        ['Proof', `payment ${funding.txid} in round ${fmt(funding.round)}`],
        ['Group', `storage deposit, registry settle call, close to ${req.kind ? 'A' : 'B'}`],
      ] as [string, string][],
    }
  }, [req, escrow, funding])
  return <TxFlow file={`settle-${req.escrow}`} build={build} onDone={onDone} />
}
