// The review-simulate-sign-submit step every action goes through. The caller builds the group; this component
// shows what it does, simulates it with empty signatures, and then signs it in the connected wallet or round-trips
// a goal-compatible file (download unsigned, `goal clerk sign` or `algokey`, upload signed).
import type algosdk from 'algosdk'
import { type ReactNode, useEffect, useState } from 'react'
import { useSession } from '../session'
import {
  type DecodedEvent,
  exportUnsigned,
  importSigned,
  type Simulation,
  type Submitted,
  signWithWallet,
  simulate,
  submit,
} from '../tx'

export interface Built {
  txns: algosdk.Transaction[]
  /** Indexes the wallet or the file signer signs (default: all). */
  mine?: number[]
  /** Signatures the page already holds (LogicSig members), by index. */
  presigned?: (Uint8Array | null)[]
  /** What the group does, in plain rows shown above the buttons. */
  summary: [string, ReactNode][]
}

export function TxFlow({
  build,
  file,
  onDone,
}: {
  /** Builds the group from current chain state; called again on "Check again". */
  build: () => Promise<Built>
  /** Download name stem, e.g. "approve-release". */
  file: string
  onDone?: (s: Submitted, events: DecodedEvent[]) => void
}) {
  const session = useSession()
  const [built, setBuilt] = useState<Built | null>(null)
  const [sim, setSim] = useState<Simulation | null>(null)
  const [busy, setBusy] = useState<string | null>('Building')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<Submitted | null>(null)
  const [nonce, setNonce] = useState(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce re-runs the check on demand
  useEffect(() => {
    let live = true
    setBuilt(null)
    setBusy('Simulating')
    setError(null)
    setSim(null)
    build()
      .then(async (b) => {
        if (!live) return
        setBuilt(b)
        const s = await simulate(b.txns, b.presigned)
        if (live) setSim(s)
      })
      .catch((e: unknown) => live && setError(message(e)))
      .finally(() => live && setBusy(null))
    return () => {
      live = false
    }
  }, [build, nonce])

  const mine = built ? (built.mine ?? built.txns.map((_, i) => i)) : []
  const wrongAccount = session.signer && mine.some((i) => built?.txns[i]?.sender.toString() !== session.address)
  const presignedOnly = !!built && mine.length === 0 && built.txns.every((_, i) => built.presigned?.[i])
  const run = (label: string, f: () => Promise<Uint8Array[]>) => {
    if (!built) return
    setBusy(label)
    setError(null)
    f()
      .then(submit)
      .then((s) => {
        setDone(s)
        onDone?.(s, sim?.events ?? [])
      })
      .catch((e: unknown) => setError(message(e)))
      .finally(() => setBusy(null))
  }

  return (
    <div className="txflow">
      {built && (
        <dl className="summary">
          {built.summary.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {sim &&
        (sim.ok ? (
          <p className="ok">
            Simulation passed{sim.events.length ? `: ${sim.events.map((e) => e.name).join(', ')}` : ''}.
          </p>
        ) : (
          <p className="bad">Simulation refused: {sim.failure}</p>
        ))}
      {wrongAccount && <p className="notice">Connect the signing account shown above.</p>}
      {error && <p className="bad">{error}</p>}
      {done ? (
        <p className="ok">
          Confirmed in round {done.round.toLocaleString('en')} · <code>{done.txid}</code>
        </p>
      ) : (
        <div className="actions">
          {presignedOnly && (
            // Every member is already signed (LogicSig): nothing for a wallet or a file to sign.
            <button
              type="button"
              className="btn btn-primary"
              disabled={!sim?.ok || !!busy}
              onClick={() =>
                // Rebuilt at the click: a LogicSig group's short validity window may have passed since review.
                run('Submitting', async () => {
                  const fresh = await build()
                  setBuilt(fresh)
                  return fresh.presigned as Uint8Array[]
                })
              }
            >
              Submit
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            hidden={presignedOnly}
            disabled={!sim?.ok || !!busy || !session.signer || wrongAccount}
            title={session.signer ? undefined : 'Connect a wallet first'}
            onClick={() =>
              built && run('Waiting for the wallet', () => signWithWallet(built.txns, mine, built.presigned))
            }
          >
            Sign in {session.wallet ?? 'wallet'}
          </button>
          <button
            type="button"
            className="btn"
            hidden={presignedOnly}
            disabled={!built || !!busy}
            onClick={() => built && download(`${file}.txn`, exportUnsigned(built.txns))}
          >
            Download unsigned
          </button>
          <label className="btn" hidden={presignedOnly}>
            Upload signed
            <input
              type="file"
              hidden
              disabled={!built || !sim?.ok || !!busy}
              onChange={(ev) => {
                const f = ev.target.files?.[0]
                ev.target.value = ''
                if (f && built)
                  run('Submitting', async () => {
                    const signed = importSigned(new Uint8Array(await f.arrayBuffer()), built.txns)
                    return signed
                  })
              }}
            />
          </label>
          <button type="button" className="btn" disabled={!!busy} onClick={() => setNonce((n) => n + 1)}>
            Check again
          </button>
        </div>
      )}
      {busy && <p className="hint">{busy}…</p>}
    </div>
  )
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function download(name: string, bytes: Uint8Array): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
