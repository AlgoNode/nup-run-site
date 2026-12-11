// The gate's governance boxes: approved releases (t), release proposals (p), hold tables (H), early records (e) and
// the booking calendar. Plain REST reads (no algosdk).
import { b64, boxValue, equal, getJson, hex } from '../chain'
import { cfg } from '../config'
import {
  type CalendarHour,
  calendarKey,
  decodeCalendar,
  decodeEarly,
  decodeHoldTable,
  decodeProposal,
  decodeReleaseBox,
  type EarlyRecord,
  type HoldEntry,
  newerFirst,
  type ReleaseBox,
  type ReleaseProposal,
} from '../contract'

export interface GateBoxes {
  releases: ReleaseBox[]
  /** On-chain release proposals (gates with proposeRelease; none on older programs). */
  proposals: ReleaseProposal[]
  /** Hold tables by target digest (hex). */
  holds: Map<string, HoldEntry[]>
  /** Early records by target digest (hex); release-tiers programs only. */
  early: Map<string, EarlyRecord>
  /** Null when the gate has no calendar box. */
  calendar: CalendarHour[] | null
}

/** Names of the gate's boxes whose first byte is one of `prefixes` (permits and receipts are skipped). */
async function boxNames(appId: number, prefixes: string): Promise<Uint8Array[]> {
  const r = await getJson<{ boxes: { name: string }[] }>(cfg.algod, `/v2/applications/${appId}/boxes`)
  return r.boxes
    .map((b) => b64(b.name))
    .filter((n) => n.length > 0 && prefixes.includes(String.fromCharCode(n[0] ?? 0)))
}

/** Reads the gate's boxes whose tag is in `tags` (all governance boxes by default). */
export async function readBoxes(appId: number, nowSeconds = Date.now() / 1000, tags = 'tpHec'): Promise<GateBoxes> {
  const names = await boxNames(appId, tags)
  const out: GateBoxes = { releases: [], proposals: [], holds: new Map(), early: new Map(), calendar: null }
  await Promise.all(
    names.map(async (name) => {
      const tag = String.fromCharCode(name[0] ?? 0)
      if (tag === 'c' && !equal(name, calendarKey)) return
      // Names are tag ‖ digest (33 bytes); a release-tiers proposal adds its flags byte (34).
      if (tag !== 'c' && name.length !== 33 && !(tag === 'p' && name.length === 34)) return
      const value = await boxValue(appId, name)
      if (!value) return
      if (tag === 't') {
        const r = decodeReleaseBox(name, value)
        if (r) out.releases.push(r)
      } else if (tag === 'p') {
        const p = decodeProposal(name, value)
        if (p) out.proposals.push(p)
      } else if (tag === 'e') {
        const e = decodeEarly(name, value)
        if (e) out.early.set(hex(e.target), e)
      } else if (tag === 'H') out.holds.set(hex(name.slice(1)), decodeHoldTable(value))
      else out.calendar = decodeCalendar(value, nowSeconds)
    }),
  )
  out.releases.sort((a, b) => hex(a.target).localeCompare(hex(b.target)))
  out.proposals.sort(
    (a, b) =>
      newerFirst(a.version, b.version) ||
      hex(a.manifest).localeCompare(hex(b.manifest)) ||
      (a.flags ?? 0) - (b.flags ?? 0),
  )
  return out
}

/** Every release proposal on the gate (p boxes), newest version first. */
export const readProposals = async (appId: number): Promise<ReleaseProposal[]> =>
  (await readBoxes(appId, undefined, 'p')).proposals
