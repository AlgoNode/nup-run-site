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
import { Act, Facts, FileAct } from './Guide'

export interface Built {
  txns: algosdk.Transaction[]
  /** Indexes the wallet or the file signer signs (default: all). */
  mine?: number[]
  /** Signatures the page already holds (LogicSig members), by index. */
  presigned?: (Uint8Array | null)[]
  /** What the group does, in plain rows shown above the buttons. */
  summary: [string, ReactNode][]
  /** The same in everyday words. When given, it is shown and the exact rows fold away. */
  plain?: [string, ReactNode][]
}

export function TxFlow({
  build,
  file,
  submitAs = { label: 'Submit', note: 'Sends it to the network. No wallet is needed.' },
  onDone,
}: {
  /** Builds the group from current chain state; called again on "Check again". */
  build: () => Promise<Built>
  /** Download name stem, e.g. "approve-release". */
  file: string
  /** The button of a group the page can send without a wallet. */
  submitAs?: { label: string; note: string }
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

  const signer = built?.txns[mine[0] ?? 0]?.sender.toString()
  const rows = built && (
    <dl className="summary">
      {built.summary.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )

  return (
    <div className="txflow">
      {built?.plain ? (
        <>
          <Facts rows={built.plain} />
          <details className="exact">
            <summary>Exact transaction details</summary>
            {rows}
          </details>
        </>
      ) : (
        rows
      )}
      {sim &&
        (sim.ok ? (
          <p className="ok">Test passed: the network would accept this. Nothing has been sent yet.</p>
        ) : (
          <p className="bad">The test failed, so this cannot be sent: {sim.failure}</p>
        ))}
      {built && !done && !presignedOnly && (!session.signer || wrongAccount) && (
        <p className="notice">
          {session.signer ? 'Your wallet is connected with another account. Connect ' : 'To sign here, connect '}
          <code>{signer}</code> with the wallet button at the top of the page.
        </p>
      )}
      {error && <p className="bad">{error}</p>}
      {done ? (
        <p className="ok">
          Confirmed in round {done.round.toLocaleString('en')} · <code>{done.txid}</code>
        </p>
      ) : (
        <div className="acts">
          {presignedOnly ? (
            // Every member is already signed (LogicSig): nothing for a wallet or a file to sign.
            <Act
              primary
              label={submitAs.label}
              note={submitAs.note}
              disabled={!sim?.ok || !!busy}
              onClick={() =>
                // Rebuilt at the click: a LogicSig group's short validity window may have passed since review.
                run('Submitting', async () => {
                  const fresh = await build()
                  setBuilt(fresh)
                  return fresh.presigned as Uint8Array[]
                })
              }
            />
          ) : (
            <Act
              primary
              label={`Sign in ${session.wallet ?? 'wallet'}`}
              note="Opens your wallet, where you check and approve it. Then it is sent."
              disabled={!sim?.ok || !!busy || !session.signer || wrongAccount}
              onClick={() =>
                built && run('Waiting for the wallet', () => signWithWallet(built.txns, mine, built.presigned))
              }
            />
          )}
          <Act
            label="Test again"
            note="Reads the chain again and repeats the test. Use it if you waited a while or the test failed."
            disabled={!!busy}
            onClick={() => setNonce((n) => n + 1)}
          />
          {!presignedOnly && (
            <details className="exact">
              <summary>Sign on another computer instead</summary>
              <Act
                label="Download unsigned"
                note="Saves a file for goal clerk sign or algokey. It holds no keys."
                disabled={!built || !!busy}
                onClick={() => built && download(`${file}.txn`, exportUnsigned(built.txns))}
              />
              <FileAct
                label="Upload signed"
                note="Checks that the signed file matches this request, then sends it."
                disabled={!built || !sim?.ok || !!busy}
                onFile={(f) =>
                  built &&
                  run('Submitting', async () => importSigned(new Uint8Array(await f.arrayBuffer()), built.txns))
                }
              />
            </details>
          )}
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
