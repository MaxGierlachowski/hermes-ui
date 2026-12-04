// What the web build learns from the page it was loaded from. Pure functions (no platform imports), so
// node --test runs them as they are (app/test/page-config.test.ts).
//
//   - The page config: a backend that serves the build injects <meta name="hermes-ui-config"> with its
//     base path, auth mode and (proxy mode) where devices get paired (server/src/page.mjs). Its presence
//     means "served by a backend": the app then talks to that backend on its own origin (cookie auth).
//     A static copy (GitHub Pages, the desktop app) has none and pairs over iroh or local HTTP.
//   - The start link: what the URL asks for when the app opens — a pairing link (#iroh=…), a
//     notification route (#/inbox/…, lib/notify-target.ts) or ?compose=<text> (a new chat, prefilled).

/** '/hermes/' → '/hermes'; anything that is not a plain absolute path → '' (cleanBasePath of shared/pairing.ts). */
function cleanBasePath(raw: unknown): string {
  const p = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : ''
  return p && /^(\/[A-Za-z0-9._~-]+)+$/.test(p) && !p.split('/').some((s) => s === '.' || s === '..') ? p : ''
}

export type PageConfig = { base: string; auth: 'token' | 'proxy'; pairingUrl: string | null }

/** The content of the meta tag; null without one (not served by a backend) or when it is unreadable. */
export function parsePageConfig(content: string | null | undefined): PageConfig | null {
  if (!content) return null
  try {
    const c = JSON.parse(content) as Record<string, unknown>
    return { base: cleanBasePath(c.base), auth: c.auth === 'proxy' ? 'proxy' : 'token', pairingUrl: typeof c.pairingUrl === 'string' && c.pairingUrl ? c.pairingUrl : null }
  } catch { return null }
}

export type StartLink = {
  /** #iroh=…&relay=…&pair=…[&base=…]: pair with that backend. */
  pairLink: string | null
  /** #/board/<id>, #/inbox/item/<id>, …: open that route once connected. */
  route: string | null
  /** ?compose=<text>: open a new chat with the composer prefilled (nothing is sent). */
  compose: string | null
  /** The URL without the parts above (search and hash), for history.replaceState. */
  clean: string
}

export function parseStartLink(url: string): StartLink {
  const u = new URL(url)
  const hash = u.hash.slice(1)
  const pairLink = /(^|&)iroh=[0-9a-fA-F]{64}/.test(hash) ? `#${hash}` : null
  const route = !pairLink && hash.startsWith('/') ? `#${hash}` : null
  const compose = u.searchParams.get('compose')?.trim() || null
  u.searchParams.delete('compose')
  const search = u.searchParams.toString()
  return { pairLink, route, compose, clean: `${u.pathname}${search ? `?${search}` : ''}${pairLink || route ? '' : u.hash}` }
}
