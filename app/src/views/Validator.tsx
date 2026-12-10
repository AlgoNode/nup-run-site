// Validator: find a node by a participating owner, its delegate B or a Réti validator ID; show its grants, booking
// and the gate's calendar; book an upgrade window or cancel (validator/Actions.tsx, loaded with algosdk on demand);
// and a new delegation (delegation/Delegation.tsx, P5). Reads go straight to algod; nothing here signs.
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { short } from '../chain'
import { cfg } from '../config'
import { useSession } from '../session'
import { type Chain, findNodes, type Node, readChain } from '../validator/find'
import { Governors } from '../validator/GovernorsPanel'
import { NodeCard } from '../validator/NodeCard'
import { liveSource } from '../validator/source'

const Actions = lazy(() => import('../validator/Actions'))
const Delegation = lazy(() => import('../delegation/Delegation'))

const src = liveSource()

export default function Validator() {
  const { address } = useSession()
  const [query, setQuery] = useState(() => decodeURIComponent(location.hash.split('?q=')[1] ?? ''))
  const [chain, setChain] = useState<Chain | null>(null)
  const [nodes, setNodes] = useState<Node[] | null>(null)
  const [pick, setPick] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const find = useCallback(async (q: string) => {
    if (!q.trim()) return
    setBusy(`Reading gate ${cfg.appId} and its delegation registry`)
    setError(null)
    try {
      const c = await readChain(src, cfg.appId)
      const found = await findNodes(src, c, q)
      setChain(c)
      setNodes(found)
      setPick((p) => (p < found.length ? p : 0))
      history.replaceState(null, '', `#/validator?q=${encodeURIComponent(q.trim())}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: run once for a query carried in the link
  useEffect(() => {
    if (query) void find(query)
  }, [])

  const node = nodes?.[pick] ?? null
  const typed = query.trim().toUpperCase()
  const owner = node
    ? (node.reti?.owner ?? (address && node.accounts.includes(address) ? address : node.accounts[0]))
    : /^[A-Z2-7]{58}$/.test(typed)
      ? typed
      : (address ?? undefined)
  const gate = chain?.gate
  const drivable = gate?.program.kind === 'current' && gate.registryPinned !== 'unknown'

  return (
    <div className="view">
      <div className="view-head">
        <h1>Validator</h1>
        <p>
          {cfg.label} · gate <code>{cfg.appId}</code>
          {chain && ` · round ${chain.gate.round.toLocaleString('en')}`}
        </p>
      </div>
      <Governors />
      <form
        className="panel find"
        onSubmit={(e) => {
          e.preventDefault()
          void find(query)
        }}
      >
        <label className="field">
          Owner, delegate or Réti validator ID
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={address ?? 'Participating account, delegate B, or a Réti validator ID'}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={!!busy || !query.trim()}>
            Find node
          </button>
          {address && address !== query && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setQuery(address)
                void find(address)
              }}
            >
              Use {short(address)}
            </button>
          )}
        </div>
      </form>
      {busy && <p className="hint">{busy}…</p>}
      {gate && gate.program.kind !== 'current' && (
        <p className="notice">
          Gate {gate.id} runs{' '}
          {gate.program.kind === 'older'
            ? `the ${gate.program.name} program`
            : `a program NodeUp ${cfg.updater} does not pin (sha256 ${gate.program.hash.slice(0, 16)}…)`}
          . This page shows it read-only.
        </p>
      )}
      {gate && gate.registryPinned !== 'current' && (
        <p className="notice">
          Delegation registry {gate.delegation}{' '}
          {gate.registryPinned === 'v0.5.0' ? 'runs the v0.5.0 program' : 'runs a program this release does not pin'}.
        </p>
      )}
      {gate && cfg.registry !== 0 && gate.delegation !== cfg.registry && (
        <p className="notice">
          The gate names delegation registry {gate.delegation}; this site was built for {cfg.registry}. Grants are read
          from the gate's.
        </p>
      )}
      {error && <p className="notice">{error}</p>}
      {nodes && nodes.length === 0 && (
        <p className="notice">
          No grant in registry {chain?.gate.delegation} names {query.trim()} as owner or delegate for gate {cfg.appId}.
          Create a delegation below.
        </p>
      )}
      {nodes && nodes.length > 1 && (
        <div className="actions">
          {nodes.map((n, i) => (
            <button
              key={`${n.kind}-${n.reti?.node ?? ''}-${n.delegate}-${n.scopeOk}`}
              type="button"
              aria-pressed={i === pick}
              className={i === pick ? 'btn btn-primary' : 'btn'}
              onClick={() => setPick(i)}
            >
              {n.reti ? `Node ${n.reti.node}` : `${n.members.length} account${n.members.length > 1 ? 's' : ''}`} · B{' '}
              {n.delegate ? short(n.delegate) : 'none'}
              {!n.scopeOk && ' · other scope'}
            </button>
          ))}
        </div>
      )}
      <div className="validator-grid">
        <div className="view">
          {chain && node && <NodeCard chain={chain} node={node} />}
          {chain && node && drivable && (
            <Suspense fallback={<p className="hint">Loading the transaction builder…</p>}>
              <Actions
                key={`${node.kind}-${node.reti?.node ?? ''}-${node.delegate}-${node.scopeOk}`}
                chain={chain}
                node={node}
                onChanged={() => void find(query)}
              />
            </Suspense>
          )}
        </div>
        <aside className="view" aria-label="New delegation">
          <Suspense fallback={null}>
            <Delegation key={owner ?? ''} owner={owner} />
          </Suspense>
        </aside>
      </div>
    </div>
  )
}
