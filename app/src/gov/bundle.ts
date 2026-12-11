// Create a release bundle by hand (nodeup/B090, operator: "Make sure a governor can create a bundle manually"): one
// manifest, from the mirror by its SHA-256 or from a local file hashed in this page, its derived version, digests and
// platform masks, and release flags chosen by the proposer. The gate keys a bundle by manifest ‖ flags, so the same
// manifest may carry several bundles. The form (ProposeForm.tsx) and the ledger test drive this module alike.
// No algosdk here: build.ts turns the action into the group.
import { boxValue, hex, sha256, short } from '../chain'
import { cfg } from '../config'
import {
  BINARY_ONLY,
  CONSENSUS,
  CRITICAL,
  decodeProposal,
  earlyKey,
  proposalDeposit,
  proposalKey,
  type ReleaseProposal,
  validFlags,
} from '../contract'
import { mirrorBytes } from '../read/manifest'
import type { Action } from './build'
import { type ManifestProposal, manifestProposal, proposeArgs } from './propose'

/** Nodes refuse a manifest over 1 MiB. */
export const MANIFEST_MAX = 1_048_576

/** A local manifest file's bytes, hashed here: the proposal it makes, or the reason it cannot be proposed. */
export async function localManifest(bytes: Uint8Array): Promise<ManifestProposal> {
  if (bytes.length > MANIFEST_MAX) throw new Error('the manifest is over 1 MiB; nodes refuse it')
  return manifestProposal(bytes, await sha256(bytes))
}

/** Whether the mirror serves exactly these bytes; a local manifest the mirror lacks is a warning, not an error. */
export async function onMirror(digest: Uint8Array): Promise<'yes' | 'absent' | 'different' | 'unreachable'> {
  try {
    const bytes = await mirrorBytes(hex(digest))
    if (!bytes) return 'absent'
    return hex(await sha256(bytes)) === hex(digest) ? 'yes' : 'different'
  } catch {
    return 'unreachable'
  }
}

/** Flags from the three choices; binary-only turns critical on (the gate refuses binary-only without it). */
export function bundleFlags(c: { critical: boolean; consensus: boolean; binaryOnly: boolean }): number {
  return (c.critical || c.binaryOnly ? CRITICAL : 0) | (c.consensus ? CONSENSUS : 0) | (c.binaryOnly ? BINARY_ONLY : 0)
}

/** Every flags value the gate accepts: 0 to 7 except binary-only without critical (4, 6). */
export const flagValues = [0, 1, 2, 3, 5, 7].filter(validFlags)

/** The bundles of one manifest already on the gate, one per flags value. */
export async function bundlesOf(manifest: Uint8Array, appId = cfg.appId): Promise<ReleaseProposal[]> {
  const found = await Promise.all(
    flagValues.map(async (f) => {
      const v = await boxValue(appId, proposalKey(manifest, f))
      return v && decodeProposal(proposalKey(manifest, f), v)
    }),
  )
  return found.filter((p): p is ReleaseProposal => p !== null)
}

export interface BundleCost {
  deposit: number
  /** Early records a binary-only bundle creates (each adds its rent). */
  newEarly: number
}

/** The deposit proposeRelease charges for this bundle at the current state, shown before signing. */
export async function bundleCost(m: ManifestProposal, flags: number, appId = cfg.appId): Promise<BundleCost> {
  const newEarly =
    flags & BINARY_ONLY
      ? (await Promise.all(m.digests.map((d) => boxValue(appId, earlyKey(d.digest))))).filter((v) => v === null).length
      : 0
  return { deposit: proposalDeposit(m.digests.length, newEarly), newEarly }
}

/** Why this proposer cannot create this bundle, or null. Mirrors the gate's asserts in proposeRelease. */
export function bundleRefusal(flags: number, seat: boolean, existing: ReleaseProposal[]): string | null {
  if (!validFlags(flags)) return 'invalid release flags'
  if (flags & BINARY_ONLY && !seat) return 'binary-only needs a critical flag and an admin seat'
  if (existing.some((p) => p.flags === flags))
    return `manifest already proposed with these flags: a bundle is written once`
  return null
}

/** The proposeRelease action the review builds, signs and submits. */
export const bundleAction = (m: ManifestProposal, flags: number): Action => ({
  method: 'proposeRelease',
  args: proposeArgs(m, flags),
})

/** "0x0007"-style mask text as the mock shows it: at least four hex digits. */
export const maskText = (mask: bigint): string => `0x${mask.toString(16).padStart(4, '0')}`

export const manifestLabel = (digest: Uint8Array): string => short(hex(digest), 6)
