// Release proposals for the action panels: what a manifest proposes (its one version and its distinct algod digests,
// as GOVERNANCE.md "Propose a release" derives them with jq) and the gate's p boxes. No algosdk here.
import { b64, boxValue, concat, equal, fromHex, getJson, hex, sha256, short } from '../chain'
import { cfg } from '../config'
import { decodeProposal, proposalKey, type ReleaseProposal } from '../contract'

export interface ManifestProposal {
  manifest: Uint8Array
  version: string
  parts: [bigint, bigint, bigint]
  /** Distinct algod digests in hex order (jq `unique`), each with the platform keys that carry it. */
  digests: { digest: Uint8Array; platforms: string[] }[]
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
    .map(([d, platforms]) => ({ digest: fromHex(d), platforms }))
  return { manifest: digest, version, parts: parts as [bigint, bigint, bigint], digests }
}

/** A manifest from the mirror, accepted only when its bytes hash to the digest (1 MiB at most, as the node reads). */
export async function fetchManifest(digest: Uint8Array): Promise<ManifestProposal> {
  const res = await fetch(`${cfg.mirror}/${hex(digest)}.json`)
  if (res.status === 404) throw new Error(`the mirror ${cfg.mirror} has no manifest ${short(hex(digest), 8)}`)
  if (!res.ok) throw new Error(`mirror: HTTP ${res.status}`)
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length > 1_048_576) throw new Error('the manifest is over 1 MiB; nodes refuse it')
  return manifestProposal(bytes, digest)
}

/** The proposal box of one manifest, or null when it was never proposed. */
export async function readProposal(manifest: Uint8Array): Promise<ReleaseProposal | null> {
  const key = proposalKey(manifest)
  const value = await boxValue(cfg.appId, key)
  return value && decodeProposal(key, value)
}

/** Every release proposal on the gate (p boxes), newest version first. */
export async function readProposals(): Promise<ReleaseProposal[]> {
  const r = await getJson<{ boxes: { name: string }[] }>(cfg.algod, `/v2/applications/${cfg.appId}/boxes`)
  const names = r.boxes.map((b) => b64(b.name)).filter((n) => n.length === 33 && n[0] === 0x70)
  const out = await Promise.all(
    names.map(async (n) => {
      const value = await boxValue(cfg.appId, n)
      return value && decodeProposal(n, value)
    }),
  )
  const key = (p: ReleaseProposal) => p.version.split('.').map(BigInt)
  return out
    .filter((p): p is ReleaseProposal => p !== null)
    .sort((a, b) => {
      const [x, y] = [key(a), key(b)]
      for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (y[i] as bigint) > (x[i] as bigint) ? 1 : -1
      return hex(a.manifest) < hex(b.manifest) ? -1 : 1
    })
}

/** Whether the proposal of `manifest` lists `target`, as approveRelease and lib/ledger.sh check_proposal require. */
export const lists = (p: ReleaseProposal | null | undefined, target: Uint8Array): boolean =>
  !!p?.digests.some((d) => equal(d, target))

/** The ABI arguments of proposeRelease(major, minor, patch, manifest, digests). */
export const proposeArgs = (p: ManifestProposal) => [...p.parts, p.manifest, concat(p.digests.map((d) => d.digest))]

/** The proposal's digests already approved for this manifest (a t box naming the same manifest). */
export const approvedOf = (
  p: ReleaseProposal,
  approved: { target: Uint8Array; manifest: Uint8Array; approved?: boolean }[],
): Uint8Array[] =>
  p.digests.filter((d) =>
    approved.some((r) => r.approved !== false && equal(r.target, d) && equal(r.manifest, p.manifest)),
  )
