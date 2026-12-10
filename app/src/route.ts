// Hash routes work on Cloudflare Pages (no rewrites) and from file://.
export type Route = 'install' | 'gov' | 'validator' | 'attest'

export function currentRoute(hash = location.hash): Route {
  const name = hash.replace(/^#\/?/, '').split(/[/?]/)[0]
  return name === 'gov' || name === 'validator' || name === 'attest' ? name : 'install'
}
