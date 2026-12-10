// The gate's governance boxes: approved releases (t), hold tables (H) and the booking calendar. Plain REST reads
// (no algosdk).
import { b64, boxValue, equal, getJson, hex } from '../chain'
import { cfg } from '../config'
import {
  type CalendarHour,
  calendarKey,
  decodeCalendar,
  decodeHoldTable,
  decodeReleaseBox,
  type HoldEntry,
  type ReleaseBox,
} from '../contract'

export interface GateBoxes {
  releases: ReleaseBox[]
  /** Hold tables by target digest (hex). */
  holds: Map<string, HoldEntry[]>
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

export async function readBoxes(appId: number, nowSeconds = Date.now() / 1000): Promise<GateBoxes> {
  const names = await boxNames(appId, 'tHc')
  const out: GateBoxes = { releases: [], holds: new Map(), calendar: null }
  await Promise.all(
    names.map(async (name) => {
      const tag = String.fromCharCode(name[0] ?? 0)
      if (tag === 'c' && !equal(name, calendarKey)) return
      if (tag !== 'c' && name.length !== 33) return
      const value = await boxValue(appId, name)
      if (!value) return
      if (tag === 't') {
        const r = decodeReleaseBox(name, value)
        if (r) out.releases.push(r)
      } else if (tag === 'H') out.holds.set(hex(name.slice(1)), decodeHoldTable(value))
      else out.calendar = decodeCalendar(value, nowSeconds)
    }),
  )
  out.releases.sort((a, b) => hex(a.target).localeCompare(hex(b.target)))
  return out
}
