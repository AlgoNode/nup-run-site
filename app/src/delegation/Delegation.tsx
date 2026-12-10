// Delegation for validators: a new delegate B, the grant request and escrow, settle, revoke and refund
// (P5 fills this in). The Validator view mounts it lazily.
export interface DelegationProps {
  /** The validator's participating account, when the Validator view has found one. */
  owner?: string
}

export default function Delegation(_: DelegationProps) {
  return null
}
