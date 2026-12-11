// Release proposals for the action panels: what a manifest proposes (its one version, its distinct algod digests and
// their platform masks, as GOVERNANCE.md "Propose a release" step 1 derives them with jq) and the gate's p boxes.
// No algosdk here.
import { boxValue, concat, equal, fromHex, hex, itob, sha256, short } from '../chain'
import { cfg } from '../config'
import { decodeProposal, proposalKey, type ReleaseProposal } from '../contract'
import platformIndex from '../generated/platform-index.json'
import { mirrorBytes } from '../read/manifest'

export interface ManifestProposal {
  manifest: Uint8Array
  version: string
  parts: [bigint, bigint, bigint]
  /** Distinct algod digests in hex order (jq `unique`), each with the platform keys that carry it and their mask. */
  digests: { digest: Uint8Array; platforms: string[]; mask: bigint }[]
}

/**
 * The 8-byte platform mask of a digest: bit i for each platform key with platform_index i in the pinned release's
 * release-sources.json (release-version.sh; jq `pow(2; index) | add`). A key with no index is refused, as there.
 */
export function platformMask(platforms: string[], index: Record<string, number> = platformIndex): bigint {
  let mask = 0n
  for (const k of platforms) {
    const i = index[k]
    if (i === undefined || !Number.isInteger(i) || i < 0 || i > 63) throw new Error(`no platform_index for ${k}`)
    mask |= 1n << BigInt(i)
  }
  return mask
}

interface ManifestJson {
  schema?: number
  artifacts?: Record<string, { version?: unknown; algod_sha256?: unknown }>
}

/** Reads a manifest's bytes, checked against its SHA-256; throws with the reason a proposal of it would be wrong. */
export async function manifestProposal(bytes: Uint8Array, digest: Uint8Array): Promise<ManifestProposal> {
  const got = await sha256(bytes)
  if (!equal(got, digest)) throw new Error(`manifest digest mismatch: the bytes hash to ${hex(got)}`)
  let m: ManifestJson
  try {
    m = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new Error('not a manifest: not JSON')
  }
  const entries = m.schema === 1 && m.artifacts && typeof m.artifacts === 'object' ? Object.entries(m.artifacts) : []
  if (!entries.length) throw new Error('not a manifest: no schema 1 artifacts')
  const versions = [...new Set(entries.map(([, a]) => a.version))]
  if (versions.length !== 1) throw new Error(`mixed versions: ${versions.join(', ')}`)
  const version = String(versions[0])
  // release.sh accepts digits only; the node compares the proposal's itob values printed as decimal numbers.
  const parts = /^\d+\.\d+\.\d+$/.test(version) ? version.split('.').map(BigInt) : []
  if (parts.length !== 3 || parts.join('.') !== version || parts.some((p) => p >= 2n ** 64n))
    throw new Error(`version ${version} is not major.minor.patch as the node reads it back`)
  const byDigest = new Map<string, string[]>()
  for (const [platform, a] of entries) {
    const d = String(a.algod_sha256)
    if (!/^[0-9a-f]{64}$/.test(d)) throw new Error(`${platform}: algod_sha256 is not 64 lowercase hex characters`)
    byDigest.set(d, [...(byDigest.get(d) ?? []), platform].sort())
  }
  if (byDigest.size > 8) throw new Error(`expected 1 to 8 digests: the manifest has ${byDigest.size} distinct ones`)
  const digests = [...byDigest]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([d, platforms]) => ({ digest: fromHex(d), platforms, mask: platformMask(platforms) }))
  return { manifest: digest, version, parts: parts as [bigint, bigint, bigint], digests }
}

/** A manifest from the mirror, accepted only when its bytes hash to the digest (1 MiB at most, as the node reads). */
export async function fetchManifest(digest: Uint8Array): Promise<ManifestProposal> {
  const bytes = await mirrorBytes(hex(digest))
  if (!bytes) throw new Error(`the mirror ${cfg.mirror} has no manifest ${short(hex(digest), 8)}`)
  if (bytes.length > 1_048_576) throw new Error('the manifest is over 1 MiB; nodes refuse it')
  return manifestProposal(bytes, digest)
}

/** The proposal box of one manifest with these flags, or null when that bundle was never proposed. */
export async function readProposal(manifest: Uint8Array, flags: number): Promise<ReleaseProposal | null> {
  const key = proposalKey(manifest, flags)
  const value = await boxValue(cfg.appId, key)
  return value && decodeProposal(key, value)
}

/** Whether the proposal of `manifest` lists `target`, as approveRelease and lib/ledger.sh check_proposal require. */
export const lists = (p: ReleaseProposal | null | undefined, target: Uint8Array): boolean =>
  !!p?.digests.some((d) => equal(d, target))

/** The ABI arguments of proposeRelease(major, minor, patch, manifest, digests, flags, masks). */
export const proposeArgs = (p: ManifestProposal, flags: number) => [
  ...p.parts,
  p.manifest,
  concat(p.digests.map((d) => d.digest)),
  flags,
  concat(p.digests.map((d) => itob(d.mask))),
]

/** The proposal's digests already approved for this bundle (a t box naming the same manifest and flags). */
export const approvedOf = (
  p: ReleaseProposal,
  approved: { target: Uint8Array; manifest: Uint8Array; flags?: number | null; approved?: boolean }[],
): Uint8Array[] =>
  p.digests.filter((d) =>
    approved.some(
      (r) =>
        r.approved !== false &&
        equal(r.target, d) &&
        equal(r.manifest, p.manifest) &&
        (r.flags ?? null) === (p.flags ?? null),
    ),
  )
