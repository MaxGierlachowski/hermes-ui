// Demo mode's plugins: the backend's plugin core (server/src/plugins/core.mjs) with the bundled plugins,
// in memory instead of files, so /demo shows exactly what a backend would. The fixtures (fictional data, a fake
// Gmail, a stand-in for Hermes' tool-less completion) come from each plugin's demo.mjs; Mails starts connected
// to its fake Gmail through a fake OAuth provider (?oauth=none: not connected yet, ?oauth=reconnect: the grant
// was revoked). Only DemoBackend uses this; with a real backend the app renders views it receives and runs no
// plugin code.
import type { InboxItem } from '@shared/types'
import { createPluginCore } from '@plugin-host/core.mjs'
import { boardView, definePlugin } from '@plugin-host/api.mjs'
import exampleManifest from '@plugins/example/plugin.json'
import exampleServer from '@plugins/example/server.mjs'
import exampleDemo from '@plugins/example/demo.mjs'
import mailsManifest from '@plugins/mails/plugin.json'
import mailsServer from '@plugins/mails/server.mjs'
import mailsDemo from '@plugins/mails/demo.mjs'

type Answer = { status: number; ok: boolean; headers: Record<string, string>; text: string }
/**
 * A plugin's demo.mjs: switched on or not, its settings and secrets, storage to start with, its stand-in for
 * Hermes' llm.oneshot (`llm`) and for the Gmail API (`gmail`, https://gmail.googleapis.com/…).
 */
type Demo = {
  enabled?: boolean; settings?: Record<string, unknown>; secrets?: Record<string, string>; storage?: Record<string, unknown>; delayMs?: Record<string, number>
  llm?: (params: { instructions?: string; input?: string }) => { text: string }
  gmail?: (url: string, init: { method?: string; body?: string }) => Promise<Answer>
}
type Bundled = { manifest: { id: string; capabilities: string[] }; definition: object; demo: Demo }

const BUNDLED: Bundled[] = [
  { manifest: mailsManifest, definition: mailsServer, demo: mailsDemo as Demo },
  { manifest: exampleManifest, definition: exampleServer, demo: exampleDemo as Demo },
]

// FNV-1a: enough to bind a demo approval to its content (the backend uses SHA-256).
function hash(s: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16)
}
const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)))

// Installing in the demo is simulated: any ZIP or https URL stages the same fictional plugin (Lesezeichen),
// a second install offers it as an update. File names or URLs with "broken" / "fail" show the error paths.
const DEMO_INSTALL = (version: string) => ({
  id: 'bookmarks', name: 'Lesezeichen', version, apiVersion: 1, icon: 'bookmark',
  description: 'Links für später: eine Karte pro Lesezeichen auf den Spalten des Boards. Ein Beispiel-Plugin aus einer ZIP-Datei oder von einer URL.',
  capabilities: ['storage', 'inbox'],
  tabs: [{ id: 'bookmarks', label: 'Lesezeichen', view: 'board' }],
  settings: [{ key: 'folder', type: 'string', label: 'Ordner', description: 'Wohin neue Lesezeichen kommen', default: 'Später lesen' }],
})
const demoInstallDefinition = definePlugin({
  async start(ctx: { log: { info: (m: string) => void } }) { ctx.log.info('started (demo)') },
  async board() {
    const now = Date.now() / 1000
    return boardView({ cards: [
      { id: 'b1', title: 'Ein Artikel über ruhige Interfaces', subtitle: 'example.com', column: 'new', time: now - 3600 },
      { id: 'b2', title: 'Notizen zur Release-Planung', subtitle: 'example.org', column: 'waiting', time: now - 7200 },
    ] as never[] }) // api.mjs infers `cards = []` as never[]
  },
})

export type DemoPlugins = { handle(method: string, path: string, body: unknown, query: URLSearchParams): Promise<{ status: number; body: unknown }> }

// The demo's network for plugins (ctx.http.fetch, the host's OAuth calls): a fake OAuth provider and the
// plugins' fake Gmail. Nothing leaves the browser.
const DEMO_ACCOUNT = 'me@example.com'
async function demoFetch(url: string, init: { method?: string; body?: string }): Promise<Answer> {
  const u = new URL(url)
  const ok = (body: unknown) => ({ status: 200, ok: true, headers: { 'content-type': 'application/json' }, text: JSON.stringify(body) })
  await new Promise((r) => setTimeout(r, 150))
  if (u.host === 'oauth2.googleapis.com' && u.pathname === '/token') return ok({ access_token: `demo-at-${Date.now()}`, refresh_token: 'demo-rt', expires_in: 3600, token_type: 'Bearer' })
  if (u.host === 'oauth2.googleapis.com' && u.pathname === '/revoke') return ok({})
  const gmail = BUNDLED.find((b) => b.demo.gmail)?.demo.gmail
  if (u.host === 'gmail.googleapis.com' && gmail) return gmail(url, init)
  return { status: 404, ok: false, headers: {}, text: JSON.stringify({ error: { code: 404, message: 'not found in the demo' } }) }
}
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export function createDemoPlugins(opts: {
  on: boolean
  /** Plugins to switch on in addition to their demo.mjs default (/demo?enable=example). */
  enable?: string[]
  /** The Google connection of Mails (default: connected; none: not connected yet; reconnect: the grant was revoked). */
  oauth?: 'none' | 'reconnect'
  emit: (event: string, data: unknown) => void
  addInbox: (item: InboxItem) => void
  startChat: (title: string | undefined, text: string) => string
  /** Whether that chat still exists (a demo draft keeps its id when it starts). */
  hasChat: (id: string) => boolean
}): DemoPlugins {
  const list = opts.on ? BUNDLED : []
  const config = { version: 1, plugins: Object.fromEntries(list.map((b) => [b.manifest.id, { enabled: b.demo.enabled !== false || !!opts.enable?.includes(b.manifest.id), granted: [...b.manifest.capabilities], settings: clone(b.demo.settings || {}) }])) }
  const stores = new Map<string, Map<string, unknown>>()
  const secrets = new Map<string, string>()
  const tokens = new Map<string, Record<string, unknown>>()
  for (const b of list) for (const [k, v] of Object.entries(b.demo.secrets || {})) secrets.set(`${b.manifest.id}/${k}`, v)
  if (list.some((b) => b.manifest.id === 'mails')) {
    if (!opts.oauth) tokens.set('mails', { access_token: 'demo-at', refresh_token: 'demo-rt', expires_at: Date.now() + 3600_000, account: DEMO_ACCOUNT, connected_at: Date.now() - 86_400_000, needs_reconnect: false })
    if (opts.oauth === 'reconnect') tokens.set('mails', { access_token: null, refresh_token: null, account: DEMO_ACCOUNT, connected_at: Date.now() - 8 * 86_400_000, needs_reconnect: true, error: 'invalid_grant' })
  }
  let n = 0
  const inboxEntry = (e: { plugin: string; pluginName: string; title: string; text?: string; body?: string; level?: string; item?: string | null; ok?: boolean }): InboxItem => ({
    id: `plugin:${e.plugin}:${++n}`, kind: 'automation', source: 'plugin', plugin: e.plugin, group: e.pluginName, sessionId: null,
    status: e.level === 'error' || e.ok === false ? 'error' : 'ok', level: (e.level as InboxItem['level']) || 'info',
    title: e.title, text: (e.text || e.body || '').slice(0, 300), body: e.body || e.text || '', at: Date.now() / 1000, read: false,
    ...(e.item ? { pluginItem: e.item } : {}),
  })
  const core = createPluginCore({
    plugins: list.map((b) => ({ manifest: b.manifest, definition: b.definition })),
    deps: {
      dev: true,
      config: { load: () => config, save: () => {} },
      secrets: {
        get: (id: string, key: string) => secrets.get(`${id}/${key}`) ?? null,
        has: (id: string, key: string) => secrets.has(`${id}/${key}`),
        set: (id: string, key: string, v: string | null) => { if (v == null) secrets.delete(`${id}/${key}`); else secrets.set(`${id}/${key}`, v) },
      },
      storage: (id: string) => {
        if (!stores.has(id)) stores.set(id, new Map(Object.entries(clone(list.find((b) => b.manifest.id === id)?.demo.storage || {}))))
        const m = stores.get(id)!
        return {
          get: async (k: string) => clone(m.get(k) ?? null),
          set: async (k: string, v: unknown) => { m.set(k, clone(v)) },
          delete: async (k: string) => { m.delete(k) },
          list: async () => [...m.keys()],
        }
      },
      broadcast: opts.emit,
      inbox: (e: Parameters<typeof inboxEntry>[0]) => { const item = inboxEntry(e); opts.addInbox(item); return item },
      push: () => null,
      audit: (a: { plugin: string; pluginName: string; summary: string; action: string; actor: string; ok: boolean; error: string | null; item: string }) =>
        opts.addInbox({ ...inboxEntry({ plugin: a.plugin, pluginName: a.pluginName, title: a.summary, text: `${a.ok ? '✓' : '✗'} ${a.action} · ${a.actor}`, item: a.item, ok: a.ok }), read: true }),
      hermes: {
        connected: () => true,
        chat: async ({ title, text }: { title?: string; text: string }) => ({ sessionId: opts.startChat(title, text) }),
        findChat: async (id: string) => (opts.hasChat(id) ? { sessionId: id } : null),
        // Only llm.oneshot (ctx.hermes.complete), answered by the plugin that asks for hermes.llm.
        call: async (method: string, params: Record<string, unknown>) => {
          const b = list.find((x) => x.manifest.capabilities.includes('hermes.llm') && x.demo.llm)
          if (method !== 'llm.oneshot' || !b?.demo.llm) throw new Error(`unknown method ${method}`)
          await new Promise((r) => setTimeout(r, b.demo.delayMs?.llm ?? 250)) // a model takes a moment
          return clone(b.demo.llm(clone(params) as { instructions?: string; input?: string }))
        },
      },
      hash,
      fetch: (url: string, init: { method?: string; body?: string }) => demoFetch(url, init),
      oauth: {
        tokens: { get: (id: string) => tokens.get(id) ?? null, set: (id: string, v: Record<string, unknown> | null) => { if (v == null) tokens.delete(id); else tokens.set(id, v) } },
        random: (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n))),
        sha256: (s: string) => hash(s), // the demo provider checks nothing
        redirectUri: (id: string) => `http://127.0.0.1:8787/api/plugins/${id}/oauth/callback`,
      },
      token: () => `demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
      log: (level: string, id: string, msg: string) => { if (level !== 'info') console.warn(`plugin ${id}: ${msg}`) },
    },
  })
  const ready = core.startAll()
  let staged: { token: string; version: string; source: { kind: 'zip'; name: string } | { kind: 'url'; url: string; resolved: string } } | null = null
  const installed = () => core.list().find((p: { id: string; source?: string }) => p.id === 'bookmarks' && p.source === 'installed') as { version: string; enabled: boolean } | undefined
  const err = (status: number, error: string) => ({ status, body: { error } })
  async function install(path: string, body: Record<string, unknown> | null) {
    await new Promise((r) => setTimeout(r, 400)) // unpacking and checking take a moment
    if (path === '/api/plugins/install') {
      const file = body?.file as { name?: string; data?: string } | undefined
      const url = typeof body?.url === 'string' ? body.url.trim() : null
      let source: NonNullable<typeof staged>['source']
      if (file) {
        if (!/\.zip$/i.test(file.name || '')) return err(400, 'not a ZIP file (or a truncated one)')
        if (/broken/i.test(file.name || '')) return err(400, 'corrupt ZIP: the central directory is missing')
        source = { kind: 'zip', name: file.name! }
      } else if (url != null) {
        if (!/^https:\/\//i.test(url)) return err(400, 'only https URLs can be installed')
        if (/fail|404/i.test(url)) return err(502, 'download failed: HTTP 404 Not Found')
        const gh = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i)
        source = { kind: 'url', url, resolved: gh ? `https://api.github.com/repos/${gh[1]}/${gh[2]}/zipball` : url }
      } else return err(400, 'send { file: { name, data } } or { url }')
      const prev = installed()
      const version = prev ? '1.1.0' : '1.0.0'
      const m = DEMO_INSTALL(version)
      staged = { token: `demo-install-${Date.now().toString(36)}`, version, source }
      return { status: 200, body: {
        token: staged.token, expiresAt: Date.now() + 600_000, id: m.id, name: m.name, version, description: m.description, icon: m.icon,
        capabilities: m.capabilities, requires: { hermesPlugins: [] }, tabs: m.tabs.map((x) => ({ id: x.id, label: x.label })), settings: m.settings.length,
        source, size: 18_432, files: 4, existing: prev ? { version: prev.version, enabled: prev.enabled } : null,
      } }
    }
    // confirm
    if (!staged || body?.token !== staged.token) return err(404, 'unknown or expired install token: upload the plugin again')
    const prev = installed()
    if (prev && body?.replace !== true) return { status: 409, body: { error: `Lesezeichen is already installed (v${prev.version}): confirm with replace to update it`, existing: prev } }
    const s = staged
    staged = null
    const plugin = await core.add({
      manifest: DEMO_INSTALL(s.version), definition: demoInstallDefinition, source: 'installed',
      installed: { from: s.source.kind === 'zip' ? s.source.name : s.source.url, kind: s.source.kind, at: Date.now() },
    }, { fresh: !prev })
    return { status: 200, body: { plugin } }
  }
  return {
    async handle(method, path, body, query) {
      await ready
      if (method === 'POST' && (path === '/api/plugins/install' || path === '/api/plugins/install/confirm')) return install(path, body as Record<string, unknown> | null)
      const del = method === 'DELETE' && path.match(/^\/api\/plugins\/([^/]+)$/)
      if (del) {
        const p = core.list().find((x: { id: string }) => x.id === decodeURIComponent(del[1])) as { source?: string } | undefined
        if (!p) return err(404, 'plugin not found')
        if (p.source !== 'installed') return err(409, 'bundled plugins can only be switched off')
        await core.remove(decodeURIComponent(del[1]))
        return { status: 200, body: { ok: true } }
      }
      // The demo has no browser round trip: "Connect" completes by itself a moment later, like the provider's redirect.
      const oauthStart = method === 'POST' && path.match(/^\/api\/plugins\/([^/]+)\/oauth\/start$/)
      if (oauthStart) {
        const r = await core.handle(method, path, body, { actor: 'Demo', query })
        if (r.status === 200) {
          const state = new URL((r.body as { url: string }).url).searchParams.get('state') || ''
          setTimeout(() => { core.oauthCallback(decodeURIComponent(oauthStart[1]), new URLSearchParams({ code: 'demo-code', state })) }, 900)
          return { status: 200, body: { ...(r.body as object), demo: true } }
        }
        return r
      }
      return core.handle(method, path, body, { actor: 'Demo', query })
    },
  }
}
