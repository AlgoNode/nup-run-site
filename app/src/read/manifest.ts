// Release manifests from the mirror (cfg.mirror/<sha256>.json), accepted only when their bytes hash to the digest the
// gate recorded. Absent manifests are normal (the mirror may not carry them yet): the view then shows the digest only.
import { hex, sha256 } from '../chain'
import { cfg } from '../config'

export type ManifestRead =
  | { state: 'ok'; version: string; platforms: string[] }
  | { state: 'absent' }
  | { state: 'mismatch' }
  | { state: 'error'; message: string }

/** Manifest reads keyed by digest (algod target or manifest, hex): the view labels releases with them. */
export type Labels = Map<string, ManifestRead>

interface ManifestJson {
  schema?: number
  artifacts?: Record<string, { version?: string; algod_sha256?: string }>
}

/** Summarises a manifest's bytes: the version(s) and the platform keys, those carrying `target` first. */
export function summarise(bytes: Uint8Array, target?: string): ManifestRead {
  const m = JSON.parse(new TextDecoder().decode(bytes)) as ManifestJson
  if (m.schema !== 1 || typeof m.artifacts !== 'object' || !m.artifacts)
    return { state: 'error', message: 'not a manifest' }
  const entries = Object.entries(m.artifacts)
  const matching = target ? entries.filter(([, a]) => a.algod_sha256 === target) : entries
  const versions = [...new Set((matching.length ? matching : entries).map(([, a]) => a.version ?? '?'))]
  return {
    state: 'ok',
    version: versions.join(', '),
    platforms: (matching.length ? matching : entries).map(([k]) => k).sort(),
  }
}

/** A manifest's bytes from the mirror, or null when the mirror has none. Callers check the bytes' SHA-256. */
export async function mirrorBytes(sha: string): Promise<Uint8Array | null> {
  const res = await fetch(`${cfg.mirror}/${sha}.json`)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`mirror: HTTP ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

const cache = new Map<string, Promise<ManifestRead>>()

export function readManifest(sha: string, target?: string): Promise<ManifestRead> {
  const key = `${sha}:${target ?? ''}`
  let p = cache.get(key)
  if (!p) {
    p = (async (): Promise<ManifestRead> => {
      try {
        const bytes = await mirrorBytes(sha)
        if (!bytes) return { state: 'absent' }
        if (hex(await sha256(bytes)) !== sha) return { state: 'mismatch' }
        return summarise(bytes, target)
      } catch (e) {
        return { state: 'error', message: e instanceof Error ? e.message : String(e) }
      }
    })()
    cache.set(key, p)
  }
  return p
}
