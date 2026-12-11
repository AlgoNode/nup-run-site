// Governance actions for admins, the guardian and automated attesters.
// Governance.tsx mounts it lazily below "Who governs". It checks the connected address against the gate state (no
// algosdk) and loads the action panels only for a role holder; anyone else gets a one-line hint.
import { lazy, Suspense } from 'react'
import { type GateState, hasMethod, type Program } from '../contract'
import { useSession } from '../session'
import { anyRole, rolesOf } from './roles'

/** A release the governance view knows about: approved (a `t` box) or under vote (from history). */
export interface KnownRelease {
  target: Uint8Array
  manifest: Uint8Array
  /** The bundle's release flags (approved, voted or proposed); null on a program before release tiers. */
  flags: number | null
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

const Actions = lazy(() => import('./Actions'))

export default function GovActions(props: GovActionsProps) {
  return <GovPanel {...props} address={useSession().address} />
}

/** What the connected address may do; exported for tests (no wallet session needed). */
export function GovPanel({ address, ...props }: GovActionsProps & { address: string | null }) {
  const roles = rolesOf(props.gate, address)
  if (props.program.kind !== 'current') return null
  if (!address)
    return <p className="hint">Admins and the guardian: connect the seat's wallet to vote, pause or check in.</p>
  if (!anyRole(roles))
    return <p className="hint">The connected address holds no seat, guardian or attester role on this gate.</p>
  // An automated attester key that is not also a seat or the guardian attests and, with proposals, proposes.
  if (roles.seat === null && !roles.guardian)
    return (
      <>
        <p className="panel hint">
          This address is an automated attester. {hasMethod('attestRelease') && <a href="#/attest">Attest a release</a>}
        </p>
        {hasMethod('proposeRelease') && (
          <Suspense fallback={<p className="hint">Loading the actions…</p>}>
            <Actions {...props} roles={roles} address={address} />
          </Suspense>
        )}
      </>
    )
  return (
    <Suspense fallback={<p className="hint">Loading the actions…</p>}>
      <Actions {...props} roles={roles} address={address} />
    </Suspense>
  )
}
