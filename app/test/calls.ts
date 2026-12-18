// Synthetic gate calls for the history tests: app args and ARC-28 event logs encoded with a given ARC-56 (the
// release's, or the next contract's from NUP_DEV_RELEASE).
import { createHash } from 'node:crypto'
import { sha512_256 } from '@noble/hashes/sha2.js'
import algosdk from 'algosdk'
import type { GateCall } from '../src/read/source'

type EventJson = { name: string; args: { type: string }[] }
type MethodJson = ConstructorParameters<typeof algosdk.ABIMethod>[0]

export const sha = (...parts: Uint8Array[]) =>
  new Uint8Array(createHash('sha256').update(Buffer.concat(parts)).digest())
export const itob = (v: bigint) => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, v)
  return b
}

export function calls(arc: { methods: MethodJson[]; events: EventJson[] } | null) {
  const methods = (arc?.methods ?? []).map((m) => new algosdk.ABIMethod(m))
  const method = (name: string) => methods.find((m) => m.name === name) as algosdk.ABIMethod
  function event(name: string, values: algosdk.ABIValue[]): Uint8Array {
    const e = (arc?.events ?? []).find((x) => x.name === name) as EventJson
    const types = e.args.map((a) => a.type).join(',')
    // ARC-28: SHA-512/256 of "Name(types)" without a return type (the compiled 0.5.14 contract logs e9506e0a for
    // PolicyChanged(uint64,uint64,uint64,uint64,uint64,uint64)).
    const sel = sha512_256(new TextEncoder().encode(`${name}(${types})`)).slice(0, 4)
    return Uint8Array.from([...sel, ...algosdk.ABIType.from(`(${types})`).encode(values)])
  }
  let n = 0
  function call(
    sender: string,
    name: string,
    args: algosdk.ABIValue[],
    logs: Uint8Array[],
    round = 1000 + n,
  ): GateCall {
    const m = method(name)
    n++
    return {
      round,
      time: 1_800_000_000 + round,
      txid: `TX${n}`,
      sender,
      appArgs: [
        m.getSelector(),
        ...m.args.map((a, i) => (a.type as algosdk.ABIType).encode(args[i] as algosdk.ABIValue)),
      ],
      logs,
      create: false,
    }
  }
  /** The approve ballot: sha256(selector ‖ sequence ‖ payload). */
  const ballot = (name: string, sequence: bigint, ...payload: Uint8Array[]) =>
    sha(method(name).getSelector(), itob(sequence), ...payload)
  return { method, event, call, ballot }
}
