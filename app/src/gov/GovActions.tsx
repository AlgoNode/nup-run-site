// Governance actions for admins, the guardian and automated attesters (P3 fills this in).
// Governance.tsx mounts it lazily below "Who governs"; it renders nothing until a wallet holding a role connects.
import type { GateState, Program } from '../contract'

/** A release the governance view knows about: approved (a `t` box) or under vote (from history). */
export interface KnownRelease {
  target: Uint8Array
  manifest: Uint8Array
  approved: boolean
  /** e.g. "v4.5.1-stable · linux/amd64, darwin/arm64" when the manifest was read. */
  label?: string
}

export interface GovActionsProps {
  gate: GateState
  program: Program
  round: number
  releases: KnownRelease[]
}

export default function GovActions(_: GovActionsProps) {
  return null
}
