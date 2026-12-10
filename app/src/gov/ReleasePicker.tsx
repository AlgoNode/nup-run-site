// Picks a release the page knows (approved or under vote) or takes its daemon and manifest digests typed by hand.
import { useEffect, useState } from 'react'
import { short } from '../chain'
import type { KnownRelease } from './GovActions'
import { parseDigest, toHex } from './roles'

export interface Picked {
  target: Uint8Array
  manifest: Uint8Array | null
}

export function ReleasePicker({
  releases,
  initial,
  onChange,
  manifest = true,
  approvedOnly = false,
}: {
  releases: KnownRelease[]
  initial?: { target: string; manifest: string }
  onChange: (p: Picked | null) => void
  /** Whether the manifest digest is needed (removeRelease and hold take the daemon digest only). */
  manifest?: boolean
  approvedOnly?: boolean
}) {
  const list = releases.filter((r) => r.approved || !approvedOnly)
  // Options are keyed by their digests, so a refreshed list never moves the selection to another release.
  const id = (r: KnownRelease) => `${toHex(r.target)}/${toHex(r.manifest)}`
  const [pick, setPick] = useState(initial?.target ? 'hand' : list[0] ? id(list[0]) : 'hand')
  const [t, setT] = useState(initial?.target ?? '')
  const [m, setM] = useState(initial?.manifest ?? '')
  const chosen = pick === 'hand' ? null : list.find((r) => id(r) === pick)
  const target = chosen ? chosen.target : parseDigest(t)
  const man = chosen ? chosen.manifest : parseDigest(m)
  const key = `${target ? toHex(target) : ''}/${man ? toHex(man) : ''}`
  // biome-ignore lint/correctness/useExhaustiveDependencies: key carries the digests
  useEffect(() => onChange(target && (man || !manifest) ? { target, manifest: man } : null), [key, manifest])
  return (
    <div className="pick">
      <label className="field">
        Release
        <select value={pick} onChange={(e) => setPick(e.target.value)}>
          {list.map((r) => (
            <option key={id(r)} value={id(r)}>
              {r.label ?? short(toHex(r.target), 8)} · {r.approved ? 'approved' : 'under vote'}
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
          target <code>{short(toHex(chosen.target), 8)}</code> · manifest{' '}
          <code>{short(toHex(chosen.manifest), 8)}</code>
        </p>
      )}
    </div>
  )
}
