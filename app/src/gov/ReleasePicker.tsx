// Picks a release the page knows (approved or under vote) or takes its daemon and manifest digests typed by hand.
// On a gate with release proposals it offers only proposed releases: a version, then one of its bundles (manifest and
// release flags), then one listed daemon digest; a digest no bundle lists cannot be approved there.
import { useEffect, useState } from 'react'
import { hex, short } from '../chain'
import { cfg } from '../config'
import { bundleId, flagText, hasMethod, type ReleaseProposal } from '../contract'
import { readProposals } from '../read/boxes'
import type { KnownRelease } from './GovActions'
import { approvedOf, fetchManifest, type ManifestProposal } from './propose'
import { parseDigest } from './roles'

/** A release proposal with the platform keys its manifest gives each digest (null when the mirror lacks it). */
export interface ProposedRelease extends ReleaseProposal {
  platforms: (string[] | null)[]
}

// Manifests by digest: their bytes never change, so each is fetched once per page.
const manifests = new Map<string, Promise<ManifestProposal | null>>()
const manifestOf = (digest: Uint8Array) => {
  let p = manifests.get(hex(digest))
  if (!p) {
    p = fetchManifest(digest).catch(() => null)
    manifests.set(hex(digest), p)
  }
  return p
}

/** The gate's release proposals; undefined on a gate without them, null while reading. Re-read when `key` changes. */
export function useProposals(key?: unknown): ProposedRelease[] | null | undefined {
  const on = hasMethod('proposeRelease')
  const [list, setList] = useState<ProposedRelease[] | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: key asks for a fresh read
  useEffect(() => {
    if (!on) return
    let live = true
    readProposals(cfg.appId)
      .then((ps) =>
        Promise.all(
          ps.map(async (p) => {
            const m = await manifestOf(p.manifest)
            const platforms = p.digests.map((d) => m?.digests.find((x) => hex(x.digest) === hex(d))?.platforms ?? null)
            return { ...p, platforms }
          }),
        ),
      )
      .then((ps) => live && setList(ps))
      .catch(() => live && setList((old) => old ?? []))
    return () => {
      live = false
    }
  }, [on, key])
  return on ? list : undefined
}

export interface Picked {
  target: Uint8Array
  manifest: Uint8Array | null
  /** The bundle's release flags (votes and attestations name them); null when unknown. */
  flags: number | null
}

export function ReleasePicker({
  releases,
  initial,
  onChange,
  manifest = true,
  approvedOnly = false,
  proposals,
}: {
  releases: KnownRelease[]
  initial?: { target: string; manifest: string; flags?: number }
  onChange: (p: Picked | null) => void
  /** Whether the manifest digest is needed (removeRelease and hold take the daemon digest only). */
  manifest?: boolean
  approvedOnly?: boolean
  /** From useProposals: given on a gate with proposals, the picker offers proposed releases only. */
  proposals?: ProposedRelease[] | null
}) {
  if (proposals !== undefined)
    return <ProposalPicker proposals={proposals} releases={releases} initial={initial} onChange={onChange} />
  return <HandPicker {...{ releases, initial, onChange, manifest, approvedOnly }} />
}

function HandPicker({
  releases,
  initial,
  onChange,
  manifest,
  approvedOnly,
}: {
  releases: KnownRelease[]
  initial?: { target: string; manifest: string; flags?: number }
  onChange: (p: Picked | null) => void
  manifest: boolean
  approvedOnly: boolean
}) {
  const list = releases.filter((r) => r.approved || !approvedOnly)
  // Options are keyed by their digests and flags, so a refreshed list never moves the selection to another release.
  const id = (r: KnownRelease) => `${hex(r.target)}/${bundleId(r.manifest, r.flags)}`
  const [pick, setPick] = useState(initial?.target ? 'hand' : list[0] ? id(list[0]) : 'hand')
  const [t, setT] = useState(initial?.target ?? '')
  const [m, setM] = useState(initial?.manifest ?? '')
  const chosen = pick === 'hand' ? null : list.find((r) => id(r) === pick)
  const target = chosen ? chosen.target : parseDigest(t)
  const man = chosen ? chosen.manifest : parseDigest(m)
  const flags = chosen ? chosen.flags : (initial?.flags ?? null)
  const key = `${target ? hex(target) : ''}/${man ? hex(man) : ''}/${flags ?? ''}`
  // biome-ignore lint/correctness/useExhaustiveDependencies: key carries the digests
  useEffect(() => onChange(target && (man || !manifest) ? { target, manifest: man, flags } : null), [key, manifest])
  return (
    <div className="pick">
      <label className="field">
        Release
        <select value={pick} onChange={(e) => setPick(e.target.value)}>
          {list.map((r) => (
            <option key={id(r)} value={id(r)}>
              {r.label ?? short(hex(r.target), 8)}
              {r.flags !== null && ` · ${flagText(r.flags)}`} · {r.approved ? 'approved' : 'under vote'}
            </option>
          ))}
          <option value="hand">Enter digests by hand</option>
        </select>
      </label>
      {pick === 'hand' && (
        <>
          <label className="field">
            Daemon digest (algod SHA-256, hex or base64)
            <input value={t} onChange={(e) => setT(e.target.value)} spellCheck={false} />
          </label>
          {manifest && (
            <label className="field">
              Manifest digest (hex or base64)
              <input value={m} onChange={(e) => setM(e.target.value)} spellCheck={false} />
            </label>
          )}
          {(t && !target) || (manifest && m && !man) ? (
            <p className="bad">A digest is 32 bytes: 64 hex characters or base64.</p>
          ) : null}
        </>
      )}
      {chosen && (
        <p className="hint">
          target <code>{short(hex(chosen.target), 8)}</code> · manifest <code>{short(hex(chosen.manifest), 8)}</code>
          {chosen.flags !== null && ` · flags ${chosen.flags} (${flagText(chosen.flags)})`}
        </p>
      )}
    </div>
  )
}

function ProposalPicker({
  proposals,
  releases,
  initial,
  onChange,
}: {
  proposals: ProposedRelease[] | null
  releases: KnownRelease[]
  initial?: { target: string; manifest: string; flags?: number }
  onChange: (p: Picked | null) => void
}) {
  const wanted = (d: string) => parseDigest(d)
  const it = initial && wanted(initial.target) && wanted(initial.manifest)
  const list = proposals ?? []
  const id = (p: ReleaseProposal) => bundleId(p.manifest, p.flags)
  // A linked manifest without flags picks its first bundle.
  const linkedManifest = it ? hex(wanted(initial.manifest) as Uint8Array) : ''
  const [sel, setSel] = useState({
    version: '',
    bundle: it ? bundleId(linkedManifest, initial.flags ?? null) : '',
    target: it ? hex(wanted(initial.target) as Uint8Array) : '',
  })
  const linked =
    list.find((p) => id(p) === sel.bundle) ??
    (it && initial.flags === undefined ? list.find((p) => hex(p.manifest) === linkedManifest) : undefined)
  // Each choice falls back to the first entry under the one above it.
  const versions = [...new Set(list.map((p) => p.version))]
  const version = versions.includes(sel.version) ? sel.version : (linked?.version ?? versions[0] ?? '')
  const manifests = list.filter((p) => p.version === version)
  const chosen = manifests.find((p) => p === linked || id(p) === sel.bundle) ?? manifests[0]
  const at = chosen
    ? Math.max(
        0,
        chosen.digests.findIndex((d) => hex(d) === sel.target),
      )
    : -1
  const target = chosen?.digests[at]
  // A linked pair no proposal lists selects nothing until another binary is picked.
  const unlisted =
    !!it &&
    !!sel.target &&
    !list.some(
      (p) =>
        (id(p) === sel.bundle || (p === linked && hex(p.manifest) === linkedManifest)) &&
        p.digests.some((d) => hex(d) === sel.target),
    )
  const key = chosen && target && !unlisted ? `${hex(target)}/${id(chosen)}` : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: key carries the digests
  useEffect(
    () => onChange(key && chosen && target ? { target, manifest: chosen.manifest, flags: chosen.flags } : null),
    [key],
  )
  if (!proposals) return <p className="hint">Reading release proposals…</p>
  if (!list.length) return <p className="hint">No release is proposed on this gate yet: propose one first.</p>
  const approved = (p: ProposedRelease) => approvedOf(p, releases).map(hex)
  const done = chosen ? approved(chosen) : []
  const label = (p: ProposedRelease, i: number) =>
    p.platforms[i]?.join(', ') ?? short(hex(p.digests[i] as Uint8Array), 8)
  return (
    <div className="pick">
      <div className="form-row">
        <label className="field">
          Version
          <select value={version} onChange={(e) => setSel({ version: e.target.value, bundle: '', target: '' })}>
            {versions.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Bundle (manifest and release flags)
          <select
            value={chosen ? id(chosen) : ''}
            onChange={(e) => setSel({ version, bundle: e.target.value, target: '' })}
          >
            {manifests.map((p) => (
              <option key={id(p)} value={id(p)}>
                {short(hex(p.manifest), 8)}
                {p.flags !== null && ` · ${flagText(p.flags)}`} · {p.digests.length} digest
                {p.digests.length > 1 ? 's' : ''} · {approved(p).length} approved
              </option>
            ))}
          </select>
        </label>
      </div>
      {chosen && (
        <label className="field">
          Binary (algod digest listed in the proposal)
          <select
            value={target ? hex(target) : ''}
            onChange={(e) => setSel({ version, bundle: id(chosen), target: e.target.value })}
          >
            {chosen.digests.map((d, i) => (
              <option key={hex(d)} value={hex(d)}>
                {label(chosen, i)} · {short(hex(d), 6)} · {done.includes(hex(d)) ? 'approved' : 'open'}
              </option>
            ))}
          </select>
        </label>
      )}
      {unlisted && <p className="bad">The linked digest pair is in no release bundle: release not proposed.</p>}
      {chosen && (
        <p className="hint">
          One vote approves one binary. Manifest {short(hex(chosen.manifest), 8)}
          {chosen.flags !== null && ` with flags ${chosen.flags} (${flagText(chosen.flags)})`}: {done.length} of{' '}
          {chosen.digests.length} digests approved, {chosen.digests.length - done.length} open. Votes for the same
          binary with other flags do not add up.
        </p>
      )}
    </div>
  )
}
