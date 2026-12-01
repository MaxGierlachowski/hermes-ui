// Demo mode's plugins: the backend's plugin core (server/src/plugins/core.mjs) with the bundled plugins,
// in memory instead of files, so /demo shows exactly what a backend would. The fixtures (fictional data,
// a fake companion in Hermes) come from each plugin's demo.mjs. Only DemoBackend uses this; with a real
// backend the app renders views it receives and runs no plugin code.
import type { InboxItem } from '@shared/types'
import { createPluginCore } from '@plugin-host/core.mjs'
import exampleManifest from '@plugins/example/plugin.json'
import exampleServer from '@plugins/example/server.mjs'
import exampleDemo from '@plugins/example/demo.mjs'
import mailsManifest from '@plugins/mails/plugin.json'
import mailsServer from '@plugins/mails/server.mjs'
import mailsDemo from '@plugins/mails/demo.mjs'

/** A plugin's demo.mjs: switched on or not, its settings, storage to start with, and the companion's RPC answers. */
type Demo = { enabled?: boolean; settings?: Record<string, unknown>; storage?: Record<string, unknown>; rpc?: ((method: string, params: Record<string, unknown>) => unknown) | null; delayMs?: Record<string, number> }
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

export type DemoPlugins = { handle(method: string, path: string, body: unknown, query: URLSearchParams): Promise<{ status: number; body: unknown }> }

export function createDemoPlugins(opts: {
  on: boolean
  /** Plugins to switch on in addition to their demo.mjs default (/demo?enable=example). */
  enable?: string[]
  emit: (event: string, data: unknown) => void
  addInbox: (item: InboxItem) => void
  startChat: (title: string | undefined, text: string) => string
}): DemoPlugins {
  const list = opts.on ? BUNDLED : []
  const config = { version: 1, plugins: Object.fromEntries(list.map((b) => [b.manifest.id, { enabled: b.demo.enabled !== false || !!opts.enable?.includes(b.manifest.id), granted: [...b.manifest.capabilities], settings: clone(b.demo.settings || {}) }])) }
  const stores = new Map<string, Map<string, unknown>>()
  const secrets = new Map<string, string>()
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
        call: async (method: string, params: Record<string, unknown>) => {
          const [, companion, ...rest] = method.split('.')
          const b = list.find((x) => x.manifest.capabilities.includes(`hermes.rpc:${companion}`))
          if (!b?.demo.rpc) throw new Error(`unknown method ${method}`)
          const name = rest.join('.')
          await new Promise((r) => setTimeout(r, b.demo.delayMs?.[name] ?? 250)) // the companion takes a moment
          return clone(b.demo.rpc(name, clone(params)))
        },
      },
      hash,
      token: () => `demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
      log: (level: string, id: string, msg: string) => { if (level !== 'info') console.warn(`plugin ${id}: ${msg}`) },
    },
  })
  const ready = core.startAll()
  return {
    async handle(method, path, body, query) {
      await ready
      return core.handle(method, path, body, { actor: 'Demo', query })
    },
  }
}
