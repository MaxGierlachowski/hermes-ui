// Where things open, by layout. On a phone (and a narrow window) a thread, the Paseo transcript, search
// and "new chat" are screens on the navigation stack. In the wide layout (desktop, large tablet) the
// thread and the transcript open in the split pane next to the board, search and "new chat" as
// overlays, so the board stays in view.
import { useEffect, useSyncExternalStore } from 'react'
import { Dimensions } from 'react-native'
import { router } from 'expo-router'
import { focusInboxItem, getState, isQuick, openThread, setTab } from './store'
import { parseTarget, type NotifyTarget } from './notify-target'

export type Layout = 'phone' | 'tablet' | 'desktop'
/** Breakpoints (window width in dp/px): tablet = two columns side by side, desktop = four + split. */
export const layoutFor = (width: number): Layout => (width >= 1024 ? 'desktop' : width >= 700 ? 'tablet' : 'phone')

export type Pane = { kind: 'thread' } | { kind: 'paseo'; agent?: string } | { kind: 'plugin'; plugin: string; item: string }
/** Settings' sections (components/settings/): the left column on the desktop, the list on a phone. */
export const SETTINGS_SECTIONS = ['general', 'bereiche', 'projects', 'labels', 'board', 'notifications', 'connection', 'plugins', 'about'] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]
export const isSettingsSection = (s: unknown): s is SettingsSection => SETTINGS_SECTIONS.includes(s as SettingsSection)
/** Settings open in the wide layout: a section, or one plugin's settings inside Plugins. */
export type SettingsNav = { section: SettingsSection; plugin?: string }
type Nav = { pane: Pane; overlay: 'search' | 'new' | null; settings: SettingsNav | null }

let nav: Nav = { pane: { kind: 'thread' }, overlay: null, settings: null }
const listeners = new Set<() => void>()
const set = (patch: Partial<Nav>) => { nav = { ...nav, ...patch }; listeners.forEach((l) => l()) }
export const getNav = () => nav
export function useNav<T>(select: (n: Nav) => T): T {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => select(nav))
}

/** Wide layout right now (read at call time, so it also holds before the home screen rendered). */
export const isWide = () => layoutFor(Dimensions.get('window').width) === 'desktop'
export const setPane = (pane: Pane) => set({ pane })
export const setOverlay = (overlay: Nav['overlay']) => set({ overlay })

// Layers above the screen (lightbox, bottom sheet, popover menu) take Esc first: the desktop
// keyboard handler leaves Esc alone while one is open.
let layers = 0
export const hasLayer = () => layers > 0
export function useLayer(open: boolean) {
  useEffect(() => {
    if (!open) return
    layers++
    return () => { layers-- }
  }, [open])
}

const threadHref = (id: string) => `/thread/${encodeURIComponent(id)}` as const

/**
 * Opens a chat: in the split pane (wide) or as a screen (phone). `replace` swaps the current screen.
 * A Chat-tab session (ADR 0022) opens in the Chat tab, whoever asks (inbox, toast, search, a push).
 * `highlight`: a search hit's message id, scrolled into view and marked.
 */
export function showThread(id: string, opts: { replace?: boolean; highlight?: number } = {}) {
  if (isQuick(id) && getState().tab !== 'chat') showTab('chat')
  openThread(id, { highlight: opts.highlight })
  if (isWide()) {
    set({ pane: { kind: 'thread' }, overlay: null, settings: null })
    if (router.canGoBack()) router.dismissTo('/')
    return
  }
  if (opts.replace) router.replace(threadHref(id))
  else router.push(threadHref(id))
}

/** The Paseo agents of a chat (and optionally one agent's transcript). */
export function showPaseo(sessionId: string, agent?: string) {
  if (isWide()) { openThread(sessionId); set({ pane: { kind: 'paseo', agent }, settings: null }); return }
  router.push({ pathname: '/paseo/[id]', params: agent ? { id: sessionId, agent } : { id: sessionId } })
}

/**
 * Settings: in the wide layout an area of the home screen under the same header as Board and Inbox
 * (components/desktop/DesktopHome.tsx), on a phone screens on the stack (/settings, /settings?section=…,
 * /settings/plugins/<id>). Without a section the phone shows the list of sections, the desktop General.
 */
export function showSettings(section?: SettingsSection, plugin?: string) {
  if (isWide()) {
    set({ settings: { section: section || 'general', ...(plugin ? { plugin } : {}) }, overlay: null })
    if (router.canGoBack()) router.dismissTo('/')
    return
  }
  if (plugin) router.push({ pathname: '/settings/plugins/[id]', params: { id: plugin } })
  else router.push(section ? { pathname: '/settings', params: { section } } : '/settings')
}
/** A tab of the home screen (Board, Inbox, …); closes Settings in the wide layout. */
export function showTab(tab: Parameters<typeof setTab>[0]) {
  if (nav.settings) set({ settings: null })
  setTab(tab)
}
export const showPluginSettings = (id: string) => showSettings('plugins', id)

/** Back in Settings: one plugin's settings → the plugin list, a section → the board (wide) / the previous screen (phone). */
export function closeSettings() {
  if (isWide()) {
    const s = nav.settings
    set({ settings: s?.plugin ? { section: s.section } : null })
    return
  }
  if (router.canGoBack()) router.back()
  else router.replace('/')
}

export function showSearch() {
  if (isWide()) set({ overlay: 'search' })
  else router.push('/search')
}

export function showNewChat() {
  if (isWide()) set({ overlay: 'new' })
  else router.push('/new')
}

/** Back from a thread / transcript: closes the pane (wide) or pops the screen. */
export function closeThread() {
  if (isWide()) { openThread(null); set({ pane: { kind: 'thread' } }); return }
  if (router.canGoBack()) router.back()
  else router.replace('/')
}

/** A plugin item's detail: in the split pane (wide) or as a screen (phone). */
export function showPluginItem(plugin: string, item: string) {
  if (isWide()) {
    set({ pane: { kind: 'plugin', plugin, item }, overlay: null, settings: null })
    if (router.canGoBack()) router.dismissTo('/')
    return
  }
  router.push({ pathname: '/plugin/[id]/[item]', params: { id: plugin, item } })
}

/** Closes a plugin item: the pane goes back to the chat (if one is open), the phone screen pops. */
export function closePluginItem() {
  if (isWide()) { set({ pane: { kind: 'thread' } }); return }
  if (router.canGoBack()) router.back()
  else router.replace('/')
}

/** The inbox at one entry (expanded, scrolled to, marked read); on a phone the screens above the home screen close. */
export function showInboxItem(id: string) {
  if (nav.settings) set({ settings: null })
  focusInboxItem(id)
  if (!isWide() && router.canGoBack()) router.dismissTo('/')
}

/**
 * A tap on a notification: a hash route (lib/notify-target.ts) or, from older notifications and the
 * desktop shell, a bare session id. Returns false when there was nothing to open.
 */
export function openTarget(target: NotifyTarget | string | null | undefined) {
  const to = typeof target !== 'string' ? target
    : target.includes('#') ? parseTarget(target)
      : target ? { tab: 'board' as const, sessionId: target, itemId: null } : null
  if (!to) return false
  if (to.itemId) { showInboxItem(to.itemId); return true }
  if (to.tab.startsWith('plugin:')) {
    showTab(to.tab)
    const plugin = to.tab.slice(7).split('.')[0]
    if (to.pluginItem) showPluginItem(plugin, to.pluginItem)
    return true
  }
  if (to.tab === 'inbox') showTab('inbox')
  if (to.tab === 'chat') showTab('chat')
  if (to.sessionId) showThread(to.sessionId)
  else if (to.tab === 'board') showTab('board')
  return true
}
