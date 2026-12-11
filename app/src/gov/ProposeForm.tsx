// Create a release bundle (the approved mock, nodeup/B090): a seat or an automated attester puts one manifest's
// version, daemon digests, platform masks and release flags on-chain (proposeRelease, GOVERNANCE.md "Propose a
// release"). The manifest comes from the mirror by its SHA-256 (typed, or #/gov?manifest=<hex>) or from a local file
// hashed in this page; the version, digests and masks are derived from its checked bytes, never typed. The manifest
// carries no flags, so they start off. Review shows every argument, simulates, then signs with the wallet or as a file.
import { useCallback, useEffect, useState } from 'react'
import { hex, short } from '../chain'
import { BINARY_ONLY, flagText, type GateState, num, type ReleaseProposal } from '../contract'
import { TxFlow } from '../ui/TxFlow'
import { releaseBallot, review, tally } from './build'
import {
  type BundleCost,
  bundleAction,
  bundleCost,
  bundleFlags,
  bundleRefusal,
  bundlesOf,
  localManifest,
  maskText,
  onMirror,
} from './bundle'
import type { KnownRelease } from './GovActions'
import { approvedOf, fetchManifest, type ManifestProposal } from './propose'
import { hashParams, parseDigest } from './roles'

type Source = 'mirror' | 'local'
type Read = { key: string } & (
  | { m: ManifestProposal; existing: ReleaseProposal[]; mirror: Awaited<ReturnType<typeof onMirror>> }
  | { error: string }
)

const algo = (micro: number) => `${(micro / 1e6).toFixed(4)} ALGO`

export function Propose({
  address,
  seat,
  gate,
  releases,
}: {
  address: string
  /** The proposer's admin seat, or null for an automated attester. */
  seat: number | null
  gate: GateState
  releases: KnownRelease[]
}) {
  const linked = hashParams().get('manifest') ?? ''
  const [source, setSource] = useState<Source>('mirror')
  const [text, setText] = useState(linked)
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null)
  const [read, setRead] = useState<Read | null>(null)
  const [choice, setChoice] = useState({ critical: false, consensus: false, binaryOnly: false })
  const [cost, setCost] = useState<{ key: string; c: BundleCost } | null>(null)
  const [open, setOpen] = useState<number | null>(null)
  const typed = parseDigest(text)
  const key = source === 'mirror' ? (typed ? `m:${hex(typed)}` : '') : file ? `f:${file.name}:${file.bytes.length}` : ''

  // biome-ignore lint/correctness/useExhaustiveDependencies: key carries the manifest source
  useEffect(() => {
    if (!key) return
    let live = true
    const load = async () => {
      const m =
        source === 'mirror'
          ? await fetchManifest(typed as Uint8Array)
          : await localManifest(file?.bytes ?? new Uint8Array())
      const [existing, mirror] = await Promise.all([
        bundlesOf(m.manifest),
        source === 'mirror' ? Promise.resolve('yes' as const) : onMirror(m.manifest),
      ])
      return { key, m, existing, mirror }
    }
    load()
      .then((r) => live && setRead(r))
      .catch((e: unknown) => live && setRead({ key, error: e instanceof Error ? e.message : String(e) }))
    return () => {
      live = false
    }
  }, [key])

  const current = read?.key === key ? read : null
  const m = current && 'm' in current ? current : null
  const flags = bundleFlags(choice)
  const costKey = m ? `${hex(m.m.manifest)}:${flags}` : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: costKey carries manifest and flags
  useEffect(() => {
    if (!m) return
    let live = true
    bundleCost(m.m, flags)
      .then((c) => live && setCost({ key: costKey, c }))
      .catch(() => live && setCost(null))
    return () => {
      live = false
    }
  }, [costKey])
  const refusal = m && bundleRefusal(flags, seat !== null, m.existing)
  const build = useCallback(async () => {
    if (!m) throw new Error('read the manifest first')
    return review(bundleAction(m.m, flags), address)
  }, [m, flags, address])
  const sequence = num(gate, 'sequence') ?? 0n

  return (
    <div className="gov-propose">
      <h2>Create a release bundle</h2>
      <p className="hint">
        {seat === null ? 'As an automated attester (automated = 1)' : `As seat ${seat} (a governor)`}. Puts one
        manifest's version, binaries and release flags on-chain, once per set of flags, for a deposit that is not
        refunded. Only a binary listed in a bundle can be approved.
      </p>
      <fieldset className="field">
        <legend>Manifest</legend>
        <label>
          <input
            type="radio"
            name="bundle-src"
            checked={source === 'mirror'}
            onChange={() => {
              setSource('mirror')
              setOpen(null)
            }}
          />{' '}
          From the mirror by SHA-256
        </label>
        <label>
          <input
            type="radio"
            name="bundle-src"
            checked={source === 'local'}
            onChange={() => {
              setSource('local')
              setOpen(null)
            }}
          />{' '}
          Local manifest file
        </label>
      </fieldset>
      {source === 'mirror' ? (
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
      ) : (
        <div className="actions">
          <label className="btn">
            Choose manifest file…
            <input
              type="file"
              accept=".json,application/json"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0]
                setOpen(null)
                setFile(f ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : null)
              }}
            />
          </label>
          {file && m && (
            <span className="hint">
              {file.name} · SHA-256 <code title={hex(m.m.manifest)}>{short(hex(m.m.manifest), 6)}</code> (hashed in this
              browser)
            </span>
          )}
        </div>
      )}
      {source === 'mirror' && text && !typed && (
        <p className="bad">A digest is 32 bytes: 64 hex characters or base64.</p>
      )}
      {key && !current && (
        <p className="hint">{source === 'mirror' ? 'Reading the manifest from the mirror…' : 'Hashing the file…'}</p>
      )}
      {current && 'error' in current && <p className="bad">{current.error}</p>}
      {m && m.mirror !== 'yes' && (
        <p className="notice">
          {m.mirror === 'different'
            ? `The mirror serves other bytes under ${short(hex(m.m.manifest), 6)}.`
            : m.mirror === 'unreachable'
              ? 'The mirror could not be checked.'
              : `The mirror has no manifest ${short(hex(m.m.manifest), 6)}.`}{' '}
          Nodes read it from the mirror or from their --mirror; publish it there before the vote ends.
        </p>
      )}
      {m && (
        <>
          <p>
            Version <strong>{m.m.version}</strong> · {m.m.digests.length} daemon binar
            {m.m.digests.length > 1 ? 'ies' : 'y'} (from the manifest, not typed)
          </p>
          <div className="table-box">
            <table>
              <thead>
                <tr>
                  <th>algod SHA-256</th>
                  <th>Platforms</th>
                  <th>Mask</th>
                </tr>
              </thead>
              <tbody>
                {m.m.digests.map((d) => (
                  <tr key={hex(d.digest)}>
                    <td>
                      <code title={hex(d.digest)}>{short(hex(d.digest), 4)}</code>
                    </td>
                    <td>{d.platforms.join(', ')}</td>
                    <td>
                      <code>{maskText(d.mask)}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <fieldset className="field">
            <legend>Release flags (set by whoever creates the bundle)</legend>
            <label>
              <input
                type="checkbox"
                checked={choice.critical || choice.binaryOnly}
                disabled={choice.binaryOnly}
                onChange={(e) => setChoice((c) => ({ ...c, critical: e.target.checked }))}
              />{' '}
              Critical
            </label>
            <label>
              <input
                type="checkbox"
                checked={choice.consensus}
                onChange={(e) => setChoice((c) => ({ ...c, consensus: e.target.checked }))}
              />{' '}
              Consensus upgrade
            </label>
            <label>
              <input
                type="checkbox"
                checked={choice.binaryOnly}
                disabled={seat === null}
                onChange={(e) => setChoice((c) => ({ ...c, binaryOnly: e.target.checked }))}
              />{' '}
              Binary-only release, source code delayed (admin seats only; turns Critical on; no early installs)
            </label>
          </fieldset>
          {m.existing.length > 0 && (
            <div className="proposal">
              <strong>Bundles of this manifest already on-chain</strong>
              {m.existing.map((p) => (
                <ExistingBundle key={p.flags} p={p} gate={gate} sequence={sequence} releases={releases} />
              ))}
              <span className="hint">
                Another bundle with different flags is allowed; the seats approve one of them.
              </span>
            </div>
          )}
          <p>
            Flags {flags} ({flagText(flags)}) · deposit{' '}
            <strong>{cost?.key === costKey ? algo(cost.c.deposit) : '…'}</strong> (bundle record, {m.m.digests.length}{' '}
            binar{m.m.digests.length > 1 ? 'ies' : 'y'}
            {cost?.key === costKey && cost.c.newEarly > 0
              ? `, ${cost.c.newEarly} early record${cost.c.newEarly > 1 ? 's' : ''}`
              : ''}
            ) · fee 0.002 ALGO
          </p>
          {flags & BINARY_ONLY ? (
            <p className="warn">
              A binary-only bundle closes the early path of every listed binary for good, also under other bundles.
              Validators book it only after the majority approves, with an acknowledgement.
            </p>
          ) : null}
          {refusal ? (
            <p className="warn">{refusal}</p>
          ) : (
            <div className="actions">
              <button type="button" className="btn btn-primary" onClick={() => setOpen((n) => (n ?? 0) + 1)}>
                Review bundle
              </button>
            </div>
          )}
          <p className="hint">
            Review shows every argument, simulates the call, then offers: sign with the connected wallet, or save an
            unsigned file to sign with <code>algokey pq sign</code> (Falcon-1024) and import the signed file.
          </p>
        </>
      )}
      {m && open !== null && <TxFlow key={open} build={build} file="propose-release" />}
    </div>
  )
}

/** One bundle of the manifest: its flags, binaries approved, and the strongest open ballot at this sequence. */
function ExistingBundle({
  p,
  gate,
  sequence,
  releases,
}: {
  p: ReleaseProposal
  gate: GateState
  sequence: bigint
  releases: KnownRelease[]
}) {
  const done = approvedOf(p, releases).length
  const flags = p.flags ?? 0
  const best = p.digests
    .map((d) => tally(gate.ballots, releaseBallot(sequence, d, p.manifest, flags), true))
    .sort((a, b) => b.approvals - a.approvals)[0]
  return (
    <span className="hint">
      flags {flags} ({flagText(flags)}) · version {p.version} · {done} of {p.digests.length} binaries approved
      {best && best.approvals + best.rejects > 0
        ? ` · ${best.approvals} approve, ${best.rejects} reject of ${best.needed} needed`
        : ''}
    </span>
  )
}
