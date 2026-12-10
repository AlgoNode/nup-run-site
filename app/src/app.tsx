import { lazy, StrictMode, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import type { Route } from './route'
import { WalletButton } from './ui/WalletButton'

const Governance = lazy(() => import('./views/Governance'))
const Validator = lazy(() => import('./views/Validator'))
const Attest = lazy(() => import('./views/Attest'))

let root: Root | null = null

function App({ route }: { route: Route }) {
  const slot = document.getElementById('wallet-slot')
  return (
    <>
      {slot && createPortal(<WalletButton />, slot)}
      <Suspense fallback={<p className="hint">Loading…</p>}>
        {route === 'gov' && <Governance />}
        {route === 'validator' && <Validator />}
        {route === 'attest' && <Attest />}
      </Suspense>
    </>
  )
}

export function render(route: Route, mount: HTMLElement): void {
  root ??= createRoot(mount)
  root.render(
    <StrictMode>
      <App route={route} />
    </StrictMode>,
  )
}
