// Who the connected address is on the gate, and which methods the release's program has. No algosdk here: the
// governance read path loads this for every visitor, and only role holders load the action panels.
import { base64, hex } from '@scure/base'
import { type GateState, guardian } from '../contract'
import arc56 from '../generated/Updater.arc56.json'

export interface Roles {
  /** Admin seat index, or null. */
  seat: number | null
  guardian: boolean
  /** One of the automated attester slots u0..u4. */
  auto: boolean
}

export function rolesOf(gate: GateState, address: string | null): Roles {
  if (!address) return { seat: null, guardian: false, auto: false }
  const seat = gate.seats.indexOf(address)
  return {
    seat: seat < 0 ? null : seat,
    guardian: guardian(gate) === address,
    auto: gate.autoAttesters.includes(address),
  }
}

export const anyRole = (r: Roles): boolean => r.seat !== null || r.guardian || r.auto

const names = new Set((arc56 as unknown as { methods: { name: string }[] }).methods.map((m) => m.name))

/** True when the release's ARC-56 has the method (the gate's program supports it). */
export const hasMethod = (name: string): boolean => names.has(name)

/** A 32-byte digest typed as 64 hex characters or base64 (with or without a "b64:" prefix). */
export function parseDigest(text: string): Uint8Array | null {
  const t = text.trim().replace(/^b64:/, '')
  try {
    const b = /^[0-9a-fA-F]{64}$/.test(t) ? hex.decode(t.toLowerCase()) : base64.decode(t)
    return b.length === 32 ? b : null
  } catch {
    return null
  }
}

export const toHex = (b: Uint8Array): string => hex.encode(b)

/** Hash-route parameters, e.g. #/attest?target=<hex>&manifest=<hex>. */
export function hashParams(hash = location.hash): URLSearchParams {
  return new URLSearchParams(hash.split('?')[1] ?? '')
}
