type Row = { key: Uint8Array; bytes?: Uint8Array; uint?: number }
// Synthetic gate state in the shape the contract writes (seatKey = prefix ‖ itob(i); h ‖ address → target ‖ until).
const enc = (b: Uint8Array) => Buffer.from(b).toString('base64')
export const seatKey = (p: string, i: number) => {
  const k = new Uint8Array(9)
  k[0] = p.charCodeAt(0)
  new DataView(k.buffer).setBigUint64(1, BigInt(i))
  return k
}
export function syntheticState(extra: Row[] = []) {
  const key = (s: string) => new TextEncoder().encode(s)
  const rows: Row[] = [
    { key: key('seats'), uint: 3 },
    { key: key('sequence'), uint: 4 },
    ...[1, 2, 3].map((f, i) => ({ key: seatKey('a', i), bytes: new Uint8Array(32).fill(f) })),
    ...extra,
  ]
  return {
    'approval-program': '',
    'clear-state-program': '',
    creator: '',
    'global-state': rows.map((r) => ({
      key: enc(r.key),
      value: r.bytes ? { type: 1, bytes: enc(r.bytes), uint: 0 } : { type: 2, bytes: '', uint: r.uint ?? 0 },
    })),
  }
}
