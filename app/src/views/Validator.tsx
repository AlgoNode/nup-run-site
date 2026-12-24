// Validator: what NodeUp does, a find form, what the chain says about the node, and one guide per task (set up, book,
// automatic, skip, cancel, end, continue). The guides load algosdk on demand. Reads go straight to algod.
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { short } from '../chain'
import { cfg } from '../config'
import { useSession } from '../session'
import { Act, HowItWorks, Trouble } from '../ui/Guide'
import { type Chain, findNodes, live, type Node, readChain } from '../validator/find'
import { Governors } from '../validator/GovernorsPanel'
import { NodeCard } from '../validator/NodeCard'
import { liveSource } from '../validator/source'

const SetupGuide = lazy(() => import('../delegation/SetupGuide'))
const EndGuide = lazy(() => import('../delegation/EndGuide').then((m) => ({ default: m.EndGuide })))
const ResumeGuide = lazy(() => import('../delegation/EndGuide').then((m) => ({ default: m.ResumeGuide })))
const guides = () => import('../validator/guides')
const BookGuide = lazy(() => guides().then((m) => ({ default: m.BookGuide })))
const AutoGuide = lazy(() => guides().then((m) => ({ default: m.AutoGuide })))
const SkipGuide = lazy(() => guides().then((m) => ({ default: m.SkipGuide })))
const CancelGuide = lazy(() => guides().then((m) => ({ default: m.CancelGuide })))

type GuideName = 'setup' | 'resume' | 'book' | 'auto' | 'skip' | 'cancel' | 'end'
/** An open guide keeps the chain and node it started from, so a reread never swaps them under the user. */
interface Open {
  name: GuideName
  chain: Chain | null
  node: Node | null
}

const src = liveSource()

export default function Validator() {
  const { address } = useSession()
  const [query, setQuery] = useState(() => decodeURIComponent(location.hash.split('?q=')[1] ?? ''))
  const [chain, setChain] = useState<Chain | null>(null)
  const [nodes, setNodes] = useState<Node[] | null>(null)
  const [pick, setPick] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [guide, setGuide] = useState<Open | null>(null)
  // The browser's Back button leaves a guide, not the page.
  useEffect(() => {
    const leave = () => setGuide(null)
    addEventListener('popstate', leave)
    return () => removeEventListener('popstate', leave)
  }, [])
  const open = (name: GuideName, c = chain, n = node) => {
    if (!guide) history.pushState(null, '', location.hash)
    setGuide({ name, chain: c, node: n })
  }
  const close = () => {
    setGuide(null)
    scrollTo({ top: 0 })
  }

  const find = useCallback(async (q: string) => {
    if (!q.trim()) return null
    setBusy(`Reading gate ${cfg.appId} and its delegation registry`)
    setError(null)
    try {
      const c = await readChain(src, cfg.appId)
      const found = await findNodes(src, c, q)
      setChain(c)
      setNodes(found)
      setPick((p) => (p < found.length ? p : 0))
      history.replaceState(null, '', `#/validator?q=${encodeURIComponent(q.trim())}`)
      return { chain: c, nodes: found }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return null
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
  const partial = !!chain?.grants.some((g) => (g.owner === typed || g.delegate === typed) && live(g, chain.gate.round))
  const drivable = gate?.program.kind === 'current' && gate.registryPinned !== 'unknown'

  /** Reads the account's node again, then opens the next guide for it, or shows the node. */
  const next = async (account: string, name?: GuideName, at?: { delegate: string; node?: number }) => {
    setQuery(account)
    const r = await find(account)
    const same = at
      ? r?.nodes.find((n) => n.scopeOk && n.delegate === at.delegate && n.reti?.node === at.node)
      : (r?.nodes.find((n) => node && n.delegate === node.delegate) ?? r?.nodes.find((n) => n.scopeOk))
    if (at && r && same) setPick(r.nodes.indexOf(same))
    if (name === 'setup') open('setup', null, null)
    else if (r && same && name) open(name, r.chain, same)
    else close()
  }
  const changed = async (name?: GuideName) => {
    const r = await find(query)
    const at = guide?.node
    const same = r?.nodes.find((n) => at && n.delegate === at.delegate && n.reti?.node === at.reti?.node && n.scopeOk)
    if (r && same && name) open(name, r.chain, same)
  }

  if (guide) {
    const { name, chain: c, node: n } = guide
    const props = c && n ? { chain: c, node: n, onClose: close, onChanged: (x?: GuideName) => void changed(x) } : null
    const key = `${name}-${c?.gate.round ?? 0}`
    return (
      <Suspense fallback={<p className="hint">Loading…</p>}>
        {name === 'setup' && <SetupGuide owner={owner} onClose={close} onNext={(a, x, at) => void next(a, x, at)} />}
        {name === 'resume' && <ResumeGuide onClose={close} onNext={(a) => void next(a)} />}
        {props && name === 'book' && <BookGuide key={key} {...props} />}
        {props && name === 'auto' && <AutoGuide key={key} {...props} />}
        {props && name === 'skip' && <SkipGuide key={key} {...props} />}
        {props && name === 'cancel' && <CancelGuide key={key} {...props} />}
        {c && n && name === 'end' && (
          <EndGuide node={n} round={c.gate.round} onClose={close} onNext={(a, x) => void next(a, x)} />
        )}
      </Suspense>
    )
  }

  // Newcomers read this first; once a node is found, the node and its tasks come first.
  const intro = (
    <>
      {!node && (
        <p className="guide-lede">
          NodeUp installs new Algorand versions on your node, at a time you choose. On this page you allow that, book
          upgrades, and stop them.
        </p>
      )}
      {!node && <HowItWorks />}
      <section className="panel acts">
        <h2>{node ? 'Another node or key' : 'New here?'}</h2>
        <Act
          primary={!node}
          label="Set up upgrades"
          note="Explains each step, the costs and the risks before you pay anything. If you used the NodeUp installer, it did this already: use “Find my node” instead."
          onClick={() => open('setup')}
        />
        <Act
          label="Continue a saved request"
          note="You stopped in the middle of a payment, or want money back that was not used."
          onClick={() => open('resume')}
        />
      </section>
    </>
  )

  return (
    <div className="view">
      <div className="view-head">
        <h1>Keep your validator up to date</h1>
        <p>
          {cfg.label} · gate <code>{cfg.appId}</code>
          {chain && ` · round ${chain.gate.round.toLocaleString('en')}`}
        </p>
      </div>
      {!node && intro}
      <form
        className="panel find"
        onSubmit={(e) => {
          e.preventDefault()
          void find(query)
        }}
      >
        <label className="field">
          Already set up? Your validator account, booking key or Réti validator number
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={address ?? 'Address or number'}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={!!busy || !query.trim()}>
            Find my node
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
          {partial
            ? `${query.trim()} has a permission, but not for a node this search can show. For a Réti node, type the Réti validator number. If several accounts run on the node, each of them must give the permission first.`
            : `Nothing is set up for ${query.trim()}. Check the address, or choose "Set up upgrades" above.`}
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
              {n.reti ? `Node ${n.reti.node}` : `${n.members.length} account${n.members.length > 1 ? 's' : ''}`} · key{' '}
              {n.delegate ? short(n.delegate) : 'none'}
              {!n.scopeOk && ' · does not match'}
            </button>
          ))}
        </div>
      )}
      {chain && node && <NodeCard chain={chain} node={node} />}
      {chain && node && drivable && (
        <section className="panel acts">
          <h2>What do you want to do?</h2>
          <Act
            primary
            label={node.permit ? 'Change the booking' : 'Book an upgrade'}
            note={
              node.permit
                ? 'Another version or time. It replaces the booking you have.'
                : 'Choose a version and when your node installs it.'
            }
            onClick={() => open('book')}
          />
          {chain.gate.tiers && node.delegate && node.scopeOk && (
            <Act
              label="Automatic upgrades"
              note="Allow approved versions to be booked without asking you each time, or turn that off."
              onClick={() => open('auto')}
            />
          )}
          {node.level && node.scopeOk && (
            <Act
              label="Skip one version"
              note="Keep automatic upgrades on, but not for a version you do not want."
              onClick={() => open('skip')}
            />
          )}
          {node.permit && (
            <Act
              label="Cancel the booking"
              note="Your node keeps its current version."
              onClick={() => open('cancel')}
            />
          )}
          <Act
            label="End the permission"
            note="Your booking key stops working for this node. Use it if the key was lost or stolen."
            onClick={() => open('end')}
          />
        </section>
      )}
      {node && intro}
      <section className="panel">
        <Trouble
          rows={[
            [
              'I lose my booking key',
              'Your stake is safe and your node keeps running. End the permission with your validator account and set up a new key. The ALGO left on the lost key is gone.',
            ],
            [
              'Someone steals it',
              'They can book or cancel approved upgrades at a bad time and spend its few ALGO. They cannot reach your stake. End the permission.',
            ],
            [
              'An upgrade fails',
              'If a check fails before the install, the old version keeps running. If the new version starts badly, you have to look at the node: NodeUp does not go back by itself.',
            ],
            [
              'nup.run is offline',
              'Permissions and bookings are on-chain, so your node still follows them. You can use an offline copy of this page or the commands of NodeUp on your node.',
            ],
          ]}
        />
      </section>
      <Governors />
    </div>
  )
}
