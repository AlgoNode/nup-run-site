// Propose a release: a seat or an automated attester puts one manifest's version and daemon digests on-chain
// (proposeRelease, GOVERNANCE.md "Propose a release"). The manifest comes from the mirror by its SHA-256, typed or
// from #/gov?manifest=<hex>; the version and the digests are derived from its checked bytes, never typed.
import { useCallback, useEffect, useState } from 'react'
import { hex, short } from '../chain'
import { proposalDeposit, type ReleaseProposal } from '../contract'
import { TxFlow } from '../ui/TxFlow'
import { review } from './build'
import { fetchManifest, type ManifestProposal, proposeArgs, readProposal } from './propose'
import { hashParams, parseDigest } from './roles'

type Read = { key: string } & ({ m: ManifestProposal; existing: ReleaseProposal | null } | { error: string })

export function Propose({ address, automated }: { address: string; automated: boolean }) {
  const [text, setText] = useState(() => hashParams().get('manifest') ?? '')
  const digest = parseDigest(text)
  const key = digest ? hex(digest) : ''
  const [read, setRead] = useState<Read | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: key carries the digest
  useEffect(() => {
    if (!digest) return
    let live = true
    Promise.all([fetchManifest(digest), readProposal(digest)])
      .then(([m, existing]) => live && setRead({ key, m, existing }))
      .catch((e: unknown) => live && setRead({ key, error: e instanceof Error ? e.message : String(e) }))
    return () => {
      live = false
    }
  }, [key])
  const current = read?.key === key ? read : null
  const m = current && 'm' in current ? current : null
  const [open, setOpen] = useState<number | null>(null)
  const build = useCallback(async () => {
    if (!m) throw new Error('read the manifest first')
    return review({ method: 'proposeRelease', args: proposeArgs(m.m) }, address)
  }, [m, address])
  return (
    <div className="gov-propose">
      <h2>Propose a release</h2>
      <p className="hint">
        {automated ? 'As an automated attester (automated = 1)' : 'As your seat'}: puts one manifest's version and
        daemon digests on-chain, once, for a deposit that is not refunded. Only a proposed binary can be approved.
      </p>
      <label className="field">
        Manifest SHA-256 (hex or base64)
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setOpen(null)
          }}
          spellCheck={false}
        />
      </label>
      {text && !digest && <p className="bad">A digest is 32 bytes: 64 hex characters or base64.</p>}
      {digest && !current && <p className="hint">Reading the manifest from the mirror…</p>}
      {current && 'error' in current && <p className="bad">{current.error}</p>}
      {m && (
        <>
          <p>
            Version <strong>{m.m.version}</strong> · {m.m.digests.length} daemon digest
            {m.m.digests.length > 1 ? 's' : ''} · deposit {(proposalDeposit(m.m.digests.length) / 1e6).toFixed(4)} ALGO
          </p>
          <ul className="digests">
            {m.m.digests.map((d) => (
              <li key={hex(d.digest)}>
                <code>{short(hex(d.digest), 8)}</code> {d.platforms.join(', ')}
              </li>
            ))}
          </ul>
          {m.existing ? (
            <p className="warn">
              Already proposed (version {m.existing.version}): a manifest is proposed once. Vote on it instead.
            </p>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => setOpen((n) => (n ?? 0) + 1)}>
              Review proposal
            </button>
          )}
        </>
      )}
      {m && open !== null && <TxFlow key={open} build={build} file="propose-release" />}
    </div>
  )
}
