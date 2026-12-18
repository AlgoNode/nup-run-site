// Entry for every page load. Keeps the static Install page as it is and mounts the app (Governance, Validator,
// Attest) only when its route is opened, so the installers page loads no framework code.
import { currentRoute } from './route'

const install = document.getElementById('install')
const mount = document.getElementById('app')
let app: Promise<typeof import('./app')> | null = null

function show(): void {
  const route = currentRoute()
  for (const a of document.querySelectorAll<HTMLAnchorElement>('.sections a')) {
    if (a.dataset.route === route) a.setAttribute('aria-current', 'page')
    else a.removeAttribute('aria-current')
  }
  if (!install || !mount) return
  const isInstall = route === 'install'
  install.hidden = !isInstall
  mount.hidden = isInstall
  if (!isInstall || app) {
    app ??= import('./app')
    void app.then((m) => m.render(route, mount))
  }
}
window.addEventListener('hashchange', show)
show()

// Service worker: hosted build only. A new version waits until the user reloads it, so a page that is open never
// switches code under a signing flow.
if (
  !__NUP__.local &&
  'serviceWorker' in navigator &&
  (location.protocol === 'https:' || location.hostname === 'localhost')
) {
  void navigator.serviceWorker.register('/sw.js').then((reg) => {
    const offer = (worker: ServiceWorker | null) => {
      if (!worker || !navigator.serviceWorker.controller) return
      const bar = document.createElement('div')
      bar.className = 'update'
      bar.setAttribute('role', 'status')
      bar.innerHTML = '<span>A new version of nup.run is ready.</span>'
      const button = document.createElement('button')
      button.className = 'btn btn-primary'
      button.type = 'button'
      button.textContent = 'Reload'
      button.onclick = () => worker.postMessage({ type: 'SKIP_WAITING' })
      bar.append(button)
      document.body.append(bar)
    }
    offer(reg.waiting)
    reg.addEventListener('updatefound', () => {
      const w = reg.installing
      w?.addEventListener('statechange', () => w.state === 'installed' && offer(w))
    })
    void reg.update()
  })
  let reloading = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!reloading) {
      reloading = true
      location.reload()
    }
  })
}

// "Install on home screen" where the browser offers it (Chrome, Edge, Android), in its own row under the links.
// iOS installs through Share > Add to Home Screen.
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  const links = document.querySelector('.links')
  if (!links || document.querySelector('.install-app')) return
  const row = document.createElement('div')
  row.className = 'install-row'
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'btn install-app'
  button.textContent = 'Install on home screen'
  button.onclick = () => {
    void (e as Event & { prompt: () => Promise<void> }).prompt()
    row.remove()
  }
  row.append(button)
  links.after(row)
})
