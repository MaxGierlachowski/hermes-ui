// Plugins in the app (ADR 0015): the backend's views (board, detail), moves and actions, and the approval
// flow of external actions. The app renders views with its own components (components/plugins/); no
// plugin code runs here. Views are cached like the board, so a plugin tab opens with the last state.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Blocks, BookOpen, Bug, Calendar, CheckSquare, FileText, Folder, GitBranch, Globe, Inbox, ListTodo, Mail, Puzzle, Rss, Star, type LucideIcon } from 'lucide-react-native'
import { VIEW_VERSION, type ActionResult, type Approval, type BoardView, type ButtonDef, type DetailView, type PluginCapability, type PluginInfo, type PluginUpdate } from '@shared/plugins'
import { api, ApiError } from './connection'
import { loadPlugins, putPlugin, toast, useStore } from './store'
import { readCache, writeCache } from './cache'
import { lang, t } from './i18n'

/** Icons a manifest may name (lucide); anything else is a puzzle piece. */
const ICONS: Record<string, LucideIcon> = {
  puzzle: Puzzle, mail: Mail, inbox: Inbox, calendar: Calendar, 'list-todo': ListTodo, 'check-square': CheckSquare,
  'file-text': FileText, folder: Folder, globe: Globe, star: Star, rss: Rss, 'git-branch': GitBranch, bug: Bug, 'book-open': BookOpen, blocks: Blocks,
}
export const pluginIcon = (name?: string | null): LucideIcon => (name && ICONS[name]) || Puzzle

/** What a capability means, for the consent dialog. */
export function capabilityLabel(c: PluginCapability) {
  if (c.startsWith('hermes.rpc:')) return t('das Hermes-Plugin „{id}“ aufrufen', { id: c.slice('hermes.rpc:'.length) })
  return t(({
    storage: 'eigene Daten auf dem Backend speichern',
    inbox: 'Einträge in der Inbox anlegen',
    push: 'Benachrichtigungen senden (ohne Inhalt)',
    'hermes.chat': 'sichtbare Hermes-Chats starten',
  } as Record<string, string>)[c] || c)
}

const enc = encodeURIComponent
const query = () => `v=${VIEW_VERSION}&lang=${lang}`
export const boardPath = (plugin: string, tab: string) => `/api/plugins/${enc(plugin)}/tabs/${enc(tab)}?${query()}`
export const detailPath = (plugin: string, item: string) => `/api/plugins/${enc(plugin)}/items/${enc(item)}?${query()}`
const cacheKey = (path: string) => `pview:${path.split('?')[0]}`

type ViewState<T> = { view: T | null; error: string | null; loading: boolean }

/**
 * A plugin view: the cached one at once, then the backend's; refetched whenever the plugin reports a
 * change (SSE `plugin`) and after `reload()`. `setView` replaces it (an action answered with the new view).
 */
export function usePluginView<T extends BoardView | DetailView>(plugin: string, path: string | null) {
  const rev = useStore((s) => s.pluginRev[plugin] || 0)
  const [st, setSt] = useState<ViewState<T>>(() => ({ view: path ? readCache<T>(cacheKey(path))?.data ?? null : null, error: null, loading: !!path }))
  const latest = useRef(path)
  latest.current = path
  const load = useCallback(async () => {
    if (!path) return
    setSt((s) => ({ ...s, loading: true }))
    try {
      const view = await api<T>(path, { timeoutMs: 60_000 })
      if (latest.current !== path) return
      writeCache(cacheKey(path), view, 300)
      setSt({ view, error: null, loading: false })
    } catch (err) {
      if (latest.current !== path) return
      setSt((s) => ({ ...s, error: err instanceof Error ? err.message : String(err), loading: false }))
    }
  }, [path])
  // A different item or tab: show its cached view right away instead of the previous one.
  useEffect(() => { setSt({ view: path ? readCache<T>(cacheKey(path))?.data ?? null : null, error: null, loading: !!path }) }, [path])
  useEffect(() => { load() }, [load, rev])
  const setView = useCallback((view: T) => { if (path) writeCache(cacheKey(path), view, 300); setSt({ view, error: null, loading: false }) }, [path])
  return { ...st, reload: load, setView }
}

/** The cached board of a plugin's tab (the detail view takes columns and allowed moves from it). */
export const cachedBoard = (plugin: string, tab: string) => readCache<BoardView>(cacheKey(boardPath(plugin, tab)))?.data ?? null

/** Columns a card in `from` may move to, by the board's `moves` (none listed = cannot move). */
export function moveTargets(board: BoardView | null, from: string | undefined) {
  if (!board || !from || !board.moves) return []
  const allowed = board.moves[from]
  if (!allowed) return []
  return board.columns.filter((c) => c.id !== from && (allowed === '*' || allowed.includes(c.id)))
}

export async function movePluginItem(plugin: string, item: string, to: string) {
  try {
    await api(`/api/plugins/${enc(plugin)}/items/${enc(item)}/move?${query()}`, { method: 'POST', json: { to } })
    return true
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error')
    return false
  }
}

export type ActionTarget = { plugin: string; item?: string; tab?: string }
const actionPath = (target: ActionTarget, action: string) => (target.item != null
  ? `/api/plugins/${enc(target.plugin)}/items/${enc(target.item)}/actions/${enc(action)}?${query()}`
  : `/api/plugins/${enc(target.plugin)}/tabs/${enc(target.tab || target.plugin)}/actions/${enc(action)}?${query()}`)

/**
 * Runs a button's action. An external action comes back with `needsApproval` first: `confirm` gets the
 * backend's summary (what exactly will happen) and only a yes sends the approval token back.
 * Returns the result, or null when cancelled or refused.
 */
export async function runPluginAction(
  target: ActionTarget, button: ButtonDef, input: Record<string, unknown>,
  confirm: (c: { title: string; text?: string; details?: string; confirmLabel: string; external: boolean }) => Promise<boolean>,
): Promise<Extract<ActionResult, { ok: true }> | null> {
  if (button.confirm && button.effect !== 'external') {
    if (!(await confirm({ title: button.confirm.title, text: button.confirm.text, confirmLabel: button.confirm.confirmLabel || button.label, external: false }))) return null
  }
  try {
    let r = await api<ActionResult>(actionPath(target, button.action), { method: 'POST', json: { input }, timeoutMs: 300_000 })
    if (!r.ok && r.needsApproval) {
      const a: Approval = r.approval
      const yes = await confirm({ title: button.confirm?.title || button.label, text: a.summary, details: a.details, confirmLabel: button.confirm?.confirmLabel || button.label, external: true })
      if (!yes) return null
      r = await api<ActionResult>(actionPath(target, button.action), { method: 'POST', json: { input, approval: a.token }, timeoutMs: 300_000 })
    }
    if (!r.ok) return null
    if (r.message) toast(r.message, 'success')
    return r
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error')
    return null
  }
}

/** PUT /api/plugins/:id; on a refusal the message (e.g. "needs consent to …") is shown and null returned. */
export async function updatePlugin(id: string, body: PluginUpdate): Promise<PluginInfo | null> {
  try {
    const p = await api<PluginInfo>(`/api/plugins/${enc(id)}`, { method: 'PUT', json: body })
    putPlugin(p)
    return p
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error')
    if (err instanceof ApiError) loadPlugins()
    return null
  }
}
