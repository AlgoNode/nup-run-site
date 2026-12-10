// The attest form: release, verdict and report digest, then TxFlow. Loaded with algosdk for a seat or attester key.
import { useCallback, useEffect, useState } from 'react'
import { hex, sha256 } from '../chain'
import { cfg } from '../config'
import { algod } from '../tx'
import { TxFlow } from '../ui/TxFlow'
import { type Action, build } from './build'
import type { KnownRelease } from './GovActions'
import { type Picked, ReleasePicker } from './ReleasePicker'
import { parseDigest } from './roles'

const verdicts = ['reproduced', 'tested', 'concern'] as const

/** Approved releases from the gate's t<target> boxes (value: approval txid ‖ manifest digest). */
async function approvedReleases(): Promise<KnownRelease[]> {
  const { boxes } = await algod.getApplicationBoxes(cfg.appId).do()
  const names = boxes.map((b) => b.name).filter((n) => n.length === 33 && n[0] === 0x74)
  return Promise.all(
    names.map(async (n) => {
      const { value } = await algod.getApplicationBoxByName(cfg.appId, n).do()
      return { target: n.slice(1), manifest: value.slice(32, 64), approved: true }
    }),
  )
}

export default function AttestForm({
  address,
  automated,
  seat,
  initial,
}: {
  address: string
  automated: boolean
  seat: number | null
  initial: { target: string; manifest: string }
}) {
  const [releases, setReleases] = useState<KnownRelease[] | null>(null)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [verdict, setVerdict] = useState(0)
  const [url, setUrl] = useState('')
  const [digest, setDigest] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [action, setAction] = useState<Action | null>(null)
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    approvedReleases()
      .then(setReleases)
      .catch(() => setReleases([]))
  }, [])
  const report = parseDigest(digest)
  const fetchReport = async () => {
    setNote('Fetching the report…')
    try {
      const res = await fetch(url, { credentials: 'omit' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const bytes = new Uint8Array(await res.arrayBuffer())
      setDigest(hex(await sha256(bytes)))
      setNote(`SHA-256 of ${bytes.length.toLocaleString('en')} bytes, computed in this page.`)
    } catch (e) {
      setNote(
        `Could not fetch it (${e instanceof Error ? e.message : String(e)}); the server's CORS or this page's connect policy may block it. Run sha256sum on the report and paste the digest.`,
      )
    }
  }
  const run = useCallback(async () => {
    if (!action) throw new Error('nothing to attest')
    const r = await build(action, address)
    return { txns: r.txns, summary: r.summary }
  }, [action, address])
  if (!releases) return <p className="hint">Reading approved releases…</p>
  return (
    <section className="panel">
      <p className="hint">
        {automated
          ? 'You attest as an automated attester (automated = 1); the call stamps no seat.'
          : `You attest as seat ${seat}; the call marks the seat active.`}
      </p>
      <ReleasePicker releases={releases} initial={initial.target ? initial : undefined} onChange={setPicked} />
      <fieldset className="field">
        <legend>Verdict</legend>
        <div className="actions">
          {verdicts.map((v, i) => (
            <label key={v}>
              <input type="radio" name="verdict" checked={verdict === i} onChange={() => setVerdict(i)} /> {i} {v}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="field">
        Report URL
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" spellCheck={false} />
      </label>
      <div className="actions">
        <button type="button" className="btn" disabled={!/^https?:\/\//.test(url)} onClick={fetchReport}>
          Hash the report
        </button>
      </div>
      <label className="field">
        Report SHA-256 (hex or base64)
        <input value={digest} onChange={(e) => setDigest(e.target.value)} spellCheck={false} />
      </label>
      {note && <p className="hint">{note}</p>}
      <button
        type="button"
        className="btn btn-primary"
        disabled={!picked?.manifest || !report}
        onClick={() => {
          if (!picked?.manifest || !report) return
          setAction({ method: 'attestRelease', args: [picked.target, picked.manifest, verdict, report] })
          setNonce((n) => n + 1)
        }}
      >
        Review attestation
      </button>
      {action && <TxFlow key={nonce} build={run} file="attest-release" />}
    </section>
  )
}
