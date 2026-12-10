// The gate's governance boxes: approved releases (t), hold tables (H) and the booking calendar.
import { hex } from '../chain'
import {
  type CalendarHour,
  decodeCalendar,
  decodeHoldTable,
  decodeReleaseBox,
  type HoldEntry,
  type ReleaseBox,
} from '../contract'
import { boxNames, boxValue } from './rest'

export interface GateBoxes {
  releases: ReleaseBox[]
  /** Hold tables by target digest (hex). */
  holds: Map<string, HoldEntry[]>
  calendar: CalendarHour[] | null
}

export async function readBoxes(appId: number, nowSeconds = Date.now() / 1000): Promise<GateBoxes> {
  const names = await boxNames(appId, 'tHc')
  const out: GateBoxes = { releases: [], holds: new Map(), calendar: null }
  await Promise.all(
    names.map(async (name) => {
      const tag = String.fromCharCode(name[0] ?? 0)
      if (tag === 'c' && new TextDecoder().decode(name) !== 'calendar') return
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

/** Holds still running at `round` on a target. */
export function activeHolds(boxes: GateBoxes, target: string, round: number): HoldEntry[] {
  return (boxes.holds.get(target) ?? []).filter((h) => h.until > BigInt(round))
}
