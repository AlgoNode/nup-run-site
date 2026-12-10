// Attest a release: an admin seat or an automated attester key records a verdict (reproduced, tested, concern) and
// the SHA-256 of its report as an Attested event. #/attest?target=<hex>&manifest=<hex> preselects the digests.
// This view reads the gate without algosdk; the form loads it only for a role holder.
import { lazy, Suspense, useEffect, useState } from 'react'
import { application } from '../chain'
import { cfg } from '../config'
import { decodeGlobal, detectProgram, type GateState, hasMethod } from '../contract'
import { hashParams, rolesOf } from '../gov/roles'
import { useSession } from '../session'

const AttestForm = lazy(() => import('../gov/AttestForm'))

export default function Attest() {
  const { address } = useSession()
  const [gate, setGate] = useState<{ state: GateState; current: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    application(cfg.appId)
      .then(async (a) =>
        setGate({ state: decodeGlobal(a.params), current: (await detectProgram(a.params)).kind === 'current' }),
      )
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [])
  const params = hashParams()
  const roles = gate ? rolesOf(gate.state, address) : null
  let body: React.ReactNode
  if (error)
    body = (
      <p className="notice">
        Could not read gate {cfg.appId}: {error}
      </p>
    )
  else if (!gate || !roles) body = <p className="hint">Reading gate {cfg.appId}…</p>
  else if (!gate.current || !hasMethod('attestRelease'))
    body = (
      <p className="notice">This gate's program has no attestations; NodeUp {cfg.updater} drives an earlier program.</p>
    )
  else if (!address) body = <p className="hint">Connect the wallet of an admin seat or an automated attester key.</p>
  else if (roles.seat === null && !roles.auto)
    body = (
      <p className="hint">The connected address is neither an admin seat nor an automated attester on this gate.</p>
    )
  else
    body = (
      <Suspense fallback={<p className="hint">Loading…</p>}>
        <AttestForm
          address={address}
          automated={roles.auto}
          seat={roles.seat}
          initial={{ target: params.get('target') ?? '', manifest: params.get('manifest') ?? '' }}
        />
      </Suspense>
    )
  return (
    <div className="view">
      <div className="view-head">
        <h1>Attest a release</h1>
        <p>
          {cfg.label} · gate <code>{cfg.appId}</code>
        </p>
      </div>
      <p className="hint">
        Admins and automated attesters publish a verdict on a release: reproduced, tested or concern, with the SHA-256
        of their report. Verdicts are advisory events; nothing on-chain reads them.
      </p>
      {body}
    </div>
  )
}
