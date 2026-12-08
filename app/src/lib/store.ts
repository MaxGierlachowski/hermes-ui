// App state: one small external store fed by the REST API + the /api/events SSE stream, both over
// iroh. Mirrors web/src/lib/store.ts (same endpoints, same events), without DOM APIs.
import { useMemo, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import type { Column, InboxItem, ModelOptions, OpenItem, OutgoingMessage, PaseoAgent, PaseoItem, QuickChat, QuickProfile, Session, Tab as TabId, ThreadMessage } from '@shared/types'
import type { PluginInfo, PluginList } from '@shared/plugins'
import { DEFAULT_LABEL, type AgentList, type BereichList, type GroupEvent, type GroupRoom, type Label, type LabelColor, type LabelList, type ProfileDetail, type ProfileList, type Routine } from '@shared/labels'
import { parsePairingLink } from '@shared/pairing'
import { activeTarget, api, ApiError, clearMedia, connect, currentTarget, deviceName, forgetGateway, getBackend, isNetworkError, pruneMedia, rememberGateway, setDemoBackend, Unauthorized, type Target } from './connection'
import { DemoBackend } from './demo'
import { clearCache, initCache, readCache, trimMessages, writeCache } from './cache'
import { appInBackground, notifyInboxItem } from './notify'
import { wantsNotification } from './push-settings'
import { t } from './i18n'
import { agentTimelinePath } from './agents'
import { deadline, makeTrack } from './sync'
import { emitLibraryEvent } from './library-events'
import { mergeWindow, oldestId, prependPage } from './thread-window'
import { DEFAULT_HEARTBEAT_MS, isQuiet, newerBuild, ResyncGate, type Hello } from '@shared/live-stream'
import { handledBuild, markBuildHandled, reloadPage, runningBuild, servesThisUi } from './ui-build'
import { unsentState } from './unsent'

export type Auth = 'unknown' | 'unpaired' | 'connecting' | 'ok' | 'refused' | 'offline'
/** board, inbox or a plugin tab (`plugin:<id>`, shared/plugins.ts). */
export type Tab = TabId

type State = {
  auth: Auth
  error: string | null
  sessions: Record<string, Session>
  gateway: boolean
  live: boolean
  /** Optional time window in days, 0 = none: the newest chats, older ones page in while scrolling. */
  days: number
  system: boolean
  /** Where the next older page starts; null = everything is loaded. */
  nextCursor: string | null
  loadingMore: boolean
  tab: Tab
  column: Column
  openId: string | null
  messages: ThreadMessage[]
  loadingThread: boolean
  /** The open thread has messages older than the oldest one loaded (lib/thread-window.ts). */
  hasMoreOlder: boolean
  loadingOlder: boolean
  /** A search hit to scroll to and mark in the open thread. */
  highlight: { id: string; msgId: number } | null
  streaming: { id: string; text: string } | null
  pendingFirst: { id: string; text: string; ts: number } | null
  inbox: { open: OpenItem[]; items: InboxItem[]; unread: number; loaded: boolean; paseo: { connected: boolean; canRespond: boolean } }
  /** An inbox entry to scroll to and expand (a notification for an automation without a chat). */
  inboxFocus: string | null
  /** In-app notices, newest last (components/Toast.tsx shows up to three as a stack). */
  toasts: ToastItem[]
  // Stale-while-revalidate: background loads in flight (header progress bar), when the board data
  // shown was loaded (the offline hint says "as of …"), and whether it came from the cache.
  syncing: number
  boardAt: number | null
  hydrated: boolean
  /** Demo mode: sample data from demo.ts instead of a backend. */
  demo: boolean
  /** Plugins of the backend (GET /api/plugins); their tabs join board and inbox when switched on. */
  plugins: PluginInfo[]
  /** Bumped by the SSE event `plugin`: mounted plugin views refetch. */
  pluginRev: Record<string, number>
  /**
   * The Chat tab (ADR 0022), kept apart from `sessions` so its chats never reach the board: the feed
   * (GET /api/quick, SSE `quick`), and cards of Chat-tab sessions opened from elsewhere (search, inbox)
   * that the loaded feed does not hold.
   */
  quick: QuickState
  /** Plain web served by the backend: the backend serves another UI build (components/NewVersionHint). */
  newBuild: string | null
  /** Labels of the active project (Hermes projects, ADR 0024), chats per label over all cards. */
  labels: LabelList
  labelCounts: Record<string, number>
  /** The board's chip filter: the labels shown (OR), empty for all. Kept per project. */
  labelFilter: string[]
  /** Agents (Hermes profiles); null until loaded. */
  profiles: ProfileList | null
  /** Bereiche (ADR 0025) and the agents of the active one; null until loaded or on an older backend. */
  bereiche: BereichList | null
  agents: AgentList | null
  /** The board's agent chips (OR), empty for all. */
  agentFilter: string[]
  /** Group chats of the active Bereich (Hermes hosted rooms). */
  groups: { supported: boolean; rooms: GroupRoom[] }
  /** Bumped by every `groups` event: an open room reads its log again. */
  groupsRev: number
  avatarRev: number
}
type QuickState = { items: Record<string, QuickChat>; cards: Record<string, Session>; nextCursor: string | null; loaded: boolean; loadingMore: boolean; profile: QuickProfile | null }
const NO_QUICK: QuickState = { items: {}, cards: {}, nextCursor: null, loaded: false, loadingMore: false, profile: null }

let state: State = {
  auth: 'unknown',
  error: null,
  sessions: {},
  gateway: false,
  live: false,
  days: 0,
  system: false,
  nextCursor: null,
  loadingMore: false,
  tab: 'board',
  column: 'doing',
  openId: null,
  messages: [],
  loadingThread: false,
  hasMoreOlder: false,
  loadingOlder: false,
  highlight: null,
  streaming: null,
  pendingFirst: null,
  inbox: { open: [], items: [], unread: 0, loaded: false, paseo: { connected: false, canRespond: false } },
  inboxFocus: null,
  toasts: [],
  syncing: 0,
  boardAt: null,
  hydrated: false,
  demo: false,
  plugins: [],
  pluginRev: {},
  quick: NO_QUICK,
  newBuild: null,
  labels: { supported: false, labels: [], profile: '' },
  labelCounts: {},
  labelFilter: [],
  profiles: null,
  bereiche: null,
  agents: null,
  agentFilter: [],
  groups: { supported: false, rooms: [] },
  groupsRev: 0,
  avatarRev: 0,
}
const listeners = new Set<() => void>()
const set = (patch: Partial<State> | ((s: State) => Partial<State>)) => {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
  listeners.forEach((l) => l())
}
export const getState = () => state
/** Plain subscription outside React (keep-alive policy). */
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => select(state))
}

/** A tap opens `sessionId`'s chat, else `itemId`'s inbox entry (an automation without a chat). `action`: a button (e.g. Undo). */
export type ToastItem = { id: number; kind: 'info' | 'error' | 'success'; text: string; description?: string; sessionId?: string | null; itemId?: string; action?: ToastAction }
export type ToastAction = { label: string; run: () => void }
let toastId = 0
/** A notice: `text` is the title, `description` an optional second line; a click opens `sessionId`. */
export function toast(text: string, kind: 'info' | 'error' | 'success' = 'info', sessionId?: string | null, description?: string, itemId?: string) {
  set((s) => ({ toasts: [...s.toasts, { id: ++toastId, kind, text, description, sessionId, itemId }].slice(-5) }))
}
/** A notice with a button (the library's "Undo"); it stays a little longer than a plain one. */
export function toastAction(text: string, kind: 'info' | 'error' | 'success', action: ToastAction, description?: string) {
  set((s) => ({ toasts: [...s.toasts, { id: ++toastId, kind, text, description, action }].slice(-5) }))
}
export const dismissToast = (id?: number) => set((s) => ({ toasts: id == null ? [] : s.toasts.filter((x) => x.id !== id) }))

const handle = (err: unknown, quiet = false) => {
  // Served by the backend: not signed in (any more) → the sign-in on the pairing screen.
  if (err instanceof Unauthorized) { set({ auth: currentTarget()?.kind === 'origin' ? 'unpaired' : 'refused' }); return }
  // A background refresh that cannot reach the backend keeps what is on screen; the header says offline.
  if (quiet && isNetworkError(err)) return
  toast(err instanceof Error ? err.message : String(err), 'error')
}

/** Counts a load the user waits for, for the header's progress bar; `quiet` (background refreshes) does not. */
const track = makeTrack((d) => set((s) => ({ syncing: Math.max(0, s.syncing + d) })))

// ---------- cache ----------
type BoardCache = { sessions: Session[]; gateway: boolean }
type QuickCache = { items: QuickChat[]; profile: QuickProfile | null }
type InboxCache = Omit<State['inbox'], 'loaded'>

/** Startup: the last board and inbox from the cache, before the connection is even up. */
function hydrate() {
  const board = readCache<BoardCache>('board')
  const inbox = readCache<InboxCache>('inbox')
  const plugins = readCache<PluginInfo[]>('plugins')
  const quick = readCache<QuickCache>('quick')
  if (quick) set({ quick: { ...NO_QUICK, items: Object.fromEntries(quick.data.items.map((x) => [x.id, x])), profile: quick.data.profile, loaded: true } })
  if (inbox) set({ inbox: { ...inbox.data, loaded: true } })
  if (plugins) set({ plugins: plugins.data })
  if (!board) return
  set({ sessions: Object.fromEntries(board.data.sessions.map((s) => [s.id, s])), gateway: false, boardAt: board.at, hydrated: true })
  pickColumn(board.data.sessions)
}
const persistBoard = () => writeCache<BoardCache>('board', { sessions: Object.values(state.sessions), gateway: state.gateway }, 1000)
const persistQuick = () => writeCache<QuickCache>('quick', { items: Object.values(state.quick.items).filter((x) => !x.id.startsWith('local:')), profile: state.quick.profile }, 1000)
const persistInbox = () => { const { loaded: _, ...rest } = state.inbox; writeCache<InboxCache>('inbox', rest, 1000) }
const threadKey = (id: string) => `thread:${id}`
const persistThread = (id: string, messages: ThreadMessage[]) => writeCache(threadKey(id), trimMessages(messages.filter((m) => !m.live)))

// ---------- startup and pairing ----------
let prefsLoaded = false
let retryTimer: ReturnType<typeof setTimeout> | undefined
// Startup marks (DevTools → Performance, scripts/measure-ui.mjs): where the cold start goes.
const mark = (name: string) => { try { globalThis.performance?.mark?.(`hk:${name}`) } catch { /* not supported */ } }

export async function bootstrap() {
  mark('bootstrap')
  clearTimeout(retryTimer)
  if (!prefsLoaded) {
    // `window` replaced `days` (0.5.1): the old default of 3 days must not stick as a filter.
    const { window, system, column } = JSON.parse((await AsyncStorage.getItem('hk_prefs')) || '{}') as { window?: number; system?: boolean; column?: Column }
    const prefs = { ...(window != null && { days: window }), ...(system != null && { system }), ...(column && { column }) }
    set(prefs)
    columnChosen = !!prefs.column
    prefsLoaded = true
  }
  if (state.demo) return
  mark('prefs')
  await initCache()
  mark('cache')
  const gw = await activeTarget()
  mark('target')
  // Not paired: nothing cached is worth keeping (e.g. what a demo left behind).
  if (!gw) { clearCache(); set({ auth: 'unpaired' }); return }
  if (!state.hydrated) hydrate()
  set({ auth: 'connecting', error: null })
  try {
    await track((async () => { await connect(gw); await start() })())
  } catch (err) {
    const refused = err instanceof Unauthorized
    // Served by the backend and not signed in (yet): the sign-in on the pairing screen (pair.tsx).
    if (refused && gw.kind === 'origin') { set({ auth: 'unpaired', error: null }); return }
    set({ auth: refused ? 'refused' : 'offline', error: err instanceof Error ? err.message : String(err) })
    // Offline with the cached board on screen: keep trying quietly.
    if (!refused) retryTimer = setTimeout(() => { if (state.auth === 'offline') bootstrap() }, 15_000)
  }
}

/**
 * Pairs with a link (#iroh=…&relay=…&pair=…[&base=…]): connects, redeems the one-time code, remembers the
 * gateway. With base (an agentbox: base=/hermes) the code is redeemed at {base}/api/pair/redeem, which
 * the agentbox answers, and the app talks to {base}/api/… from then on.
 */
export async function pair(link: string) {
  const p = parsePairingLink(link)
  if (!p) throw new Error(t('Das ist kein Kopplungslink (#iroh=…).'))
  if (state.demo) await exitDemo()
  set({ auth: 'connecting', error: null })
  const gateway: Target = { endpointId: p.endpointId, relayUrl: p.relayUrl, ...(p.base ? { base: p.base } : {}) }
  try {
    await connect(gateway)
    if (p.code) await api('/api/pair/redeem', { method: 'POST', json: { code: p.code, name: deviceName() }, timeoutMs: 30_000 })
    await rememberGateway(gateway)
    await start()
    toast(t('Gerät gekoppelt'), 'success')
  } catch (err) {
    set({ auth: 'unpaired', error: err instanceof Error ? err.message : String(err) })
    throw err
  }
}

/** Desktop / web: a backend on this machine, reached over plain HTTP with its token (no iroh). */
export async function connectLocal(baseUrl: string, token: string) {
  if (state.demo) await exitDemo()
  set({ auth: 'connecting', error: null })
  const target: Target = { kind: 'http', baseUrl: baseUrl.replace(/\/$/, ''), token }
  try {
    await connect(target)
    await rememberGateway(target)
    await start()
  } catch (err) {
    set({ auth: 'unpaired', error: err instanceof Error ? err.message : String(err) })
    throw err
  }
}

/**
 * Web, served by the backend (token mode): signs this browser in with the board token. The backend
 * answers with the HttpOnly device cookie; from then on every request of this page carries it.
 */
export async function signInHere(token: string) {
  if (state.demo) await exitDemo()
  set({ auth: 'connecting', error: null })
  try {
    await connect({ kind: 'origin' })
    await api('/api/login', { method: 'POST', json: { token, name: deviceName() } })
    await start()
  } catch (err) {
    set({ auth: 'unpaired', error: null })
    throw err instanceof Unauthorized ? new Error(t('Token falsch')) : err
  }
}

/** Demo mode: the app with sample data and no backend, e.g. for a first look or an app review. */
export async function startDemo(opts: { longThread?: number; board?: number; limits?: boolean; plugins?: boolean; enable?: string[]; quick?: boolean; models?: boolean } = {}) {
  clearTimeout(retryTimer)
  stopEvents()
  clearCache()
  setDemoBackend(new DemoBackend(opts))
  emitLibraryEvent({ rev: -1, reason: 'reset' })
  set({ demo: true, auth: 'connecting', error: null, sessions: {}, openId: null, messages: [], hydrated: false, boardAt: null, plugins: [], tab: 'board', quick: NO_QUICK })
  await start()
}

export async function exitDemo() {
  stopEvents()
  setDemoBackend(null)
  emitLibraryEvent({ rev: -1, reason: 'reset' })
  clearCache()
  clearMedia()
  set({ demo: false, auth: 'unpaired', sessions: {}, openId: null, messages: [], streaming: null, hydrated: false, boardAt: null, inbox: { ...state.inbox, open: [], items: [], unread: 0, loaded: false }, plugins: [], tab: 'board', quick: NO_QUICK })
}

export async function unpair() {
  if (state.demo) return exitDemo()
  // Served by the backend: sign out (the device cookie is revoked and cleared).
  if ((await activeTarget())?.kind === 'origin') await api('/api/logout', { method: 'POST' }).catch(() => {})
  stopEvents()
  await forgetGateway()
  emitLibraryEvent({ rev: -1, reason: 'reset' })
  clearCache()
  clearMedia()
  set({ auth: 'unpaired', sessions: {}, openId: null, messages: [], hydrated: false, boardAt: null, inbox: { ...state.inbox, open: [], items: [], unread: 0, loaded: false }, plugins: [], tab: 'board', quick: NO_QUICK })
}

async function start() {
  const t0 = Date.now()
  // The Chat tab's feed with the board: a push or link to one of its chats must know it is one (ADR 0022).
  await Promise.all([loadSessions(true), loadQuick(true)])
  mark('sessions')
  console.log(`[hermes-ui] board loaded in ${Date.now() - t0} ms (${Object.keys(state.sessions).length} sessions)`)
  set({ auth: 'ok' })
  connectEvents()
  loadInbox()
  loadPlugins()
  loadLabels()
  loadProfiles()
  loadBereiche()
  setTimeout(pruneMedia, 5000)
}

// ---------- loading ----------
// The board loads in pages (newest activity first). A reload fetches the first page again; once older
// pages were scrolled in, it merges by id and keeps everything loaded (and the cursor), so live
// refreshes never drop them and no row between the pages goes missing. A filter change starts over.
type Page = { sessions: Session[]; nextCursor?: string | null; gateway: boolean }
const PAGE = 50
const sessionsUrl = (before?: string) => `/api/sessions?limit=${PAGE}&system=${state.system ? 1 : 0}${state.days ? `&days=${state.days}` : ''}${state.labelFilter.length ? `&labels=${state.labelFilter.map(encodeURIComponent).join(',')}` : ''}${state.agentFilter.length ? `&agents=${state.agentFilter.map(encodeURIComponent).join(',')}` : ''}${before ? `&before=${encodeURIComponent(before)}` : ''}`
let paged = false // a later page was loaded since the last reset
let generation = 0 // bumped by a filter change: answers to older requests are dropped

/** quiet: a background refresh (live catch-up, foreground resume) that does not show the progress bar. */
export async function loadSessions(throwing = false, reset = false, quiet = false) {
  const gen = reset ? ++generation : generation
  if (reset) paged = false
  try {
    const page = await track(api<Page>(sessionsUrl()), quiet)
    if (gen !== generation) return true
    const first = Object.fromEntries(page.sessions.map((s) => [s.id, s]))
    set((st) => paged
      ? { gateway: page.gateway, sessions: { ...st.sessions, ...first }, boardAt: Date.now() }
      : { gateway: page.gateway, sessions: first, nextCursor: page.nextCursor ?? null, boardAt: Date.now() })
    persistBoard()
    pickColumn(page.sessions)
    return true
  } catch (err) {
    if (throwing) throw err
    handle(err, true)
    return false
  }
}

/** Next older page (infinite scroll at the end of a column). */
export async function loadMore() {
  const cursor = state.nextCursor
  if (!cursor || state.loadingMore || state.demo) return
  const gen = generation
  set({ loadingMore: true })
  try {
    const page = await track(api<Page>(sessionsUrl(cursor)))
    if (gen !== generation) return
    paged = true
    set((st) => ({ sessions: { ...Object.fromEntries(page.sessions.map((s) => [s.id, s])), ...st.sessions }, nextCursor: page.nextCursor ?? null }))
    persistBoard()
  } catch (err) { handle(err, true) } finally { if (gen === generation) set({ loadingMore: false }) }
}

// Until the user picked a column: Waiting when something there needs an answer (like the web UI),
// otherwise the first one with cards (Doing, Waiting, New, Done).
function pickColumn(sessions: Session[]) {
  if (columnChosen) return
  const attention = sessions.some((s) => s.column === 'waiting' && s.pending?.length)
  const first = attention ? 'waiting' : (['doing', 'waiting', 'new', 'done'] as Column[]).find((c) => sessions.some((s) => s.column === c))
  if (first) set({ column: first })
}

let columnChosen = false
export async function setPrefs(patch: Partial<Pick<State, 'days' | 'system' | 'column'>>) {
  if (patch.column) columnChosen = true
  set(patch)
  await AsyncStorage.setItem('hk_prefs', JSON.stringify({ window: state.days, system: state.system, column: state.column }))
  if ('days' in patch || 'system' in patch) { set({ sessions: {}, nextCursor: null, loadingMore: false }); loadSessions(false, true) }
}
export const setTab = (tab: Tab) => { set({ tab }); if (tab === 'inbox') loadInbox(); if (tab === 'chat') loadQuick(true) }

// ---------- plugins ----------
/** The plugin catalog; an older backend without plugins answers 404, which means: none. */
export async function loadPlugins() {
  try {
    const r = await api<PluginList>('/api/plugins')
    const plugins = Array.isArray(r?.plugins) ? r.plugins : []
    set({ plugins })
    writeCache('plugins', plugins, 500)
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) { set({ plugins: [] }); return }
    handle(err, true)
  }
}
/** A plugin after a change (PUT /api/plugins/:id) replaces its entry. */
export function putPlugin(p: PluginInfo) {
  set((st) => ({ plugins: st.plugins.some((x) => x.id === p.id) ? st.plugins.map((x) => (x.id === p.id ? p : x)) : [...st.plugins, p] }))
  writeCache('plugins', state.plugins, 500)
}
const bumpPlugin = (id: string) => set((st) => ({ pluginRev: { ...st.pluginRev, [id]: (st.pluginRev[id] || 0) + 1 } }))
/** Opens the inbox at one entry (expanded, scrolled to); the inbox clears the focus once it is shown. */
export const focusInboxItem = (id: string | null) => { set({ inboxFocus: id }); if (id) setTab('inbox') }

// A Chat-tab session never lands in `sessions` (the board): its card goes to the feed entry, or to `quick.cards`.
function upsert(s: Session) {
  if (s.quick) { putQuick(s); return }
  set((st) => ({ sessions: { ...st.sessions, [s.id]: s } }))
  persistBoard()
}
function remove(id: string) {
  set((st) => {
    const sessions = { ...st.sessions }
    delete sessions[id]
    const items = { ...st.quick.items }
    delete items[id]
    return { sessions, quick: { ...st.quick, items } }
  })
  persistBoard()
}

// ---------- Chat tab (ADR 0022) ----------
// Ids known to be Chat-tab sessions (feed, SSE, inbox entries, search hits): they open in the Chat tab.
const quickIds = new Set<string>()
export const markQuick = (id: string | null | undefined) => { if (id) quickIds.add(id) }
export const isQuick = (id: string | null | undefined) => !!id && (quickIds.has(id) || !!state.quick.items[id] || !!state.quick.cards[id])
/** The card of a chat, board or Chat tab (the thread pane shows both). */
export const sessionOf = (st: State, id: string): Session | undefined => st.sessions[id] ?? st.quick.items[id] ?? st.quick.cards[id]

/** A full feed entry replaces its own; a bare card (thread refresh, answer) updates the entry or `cards`. */
function putQuick(s: Session | QuickChat) {
  markQuick(s.id)
  set((st) => {
    const prev = st.quick.items[s.id]
    if ('message' in s) return { quick: { ...st.quick, items: { ...st.quick.items, [s.id]: s } } }
    if (prev) return { quick: { ...st.quick, items: { ...st.quick.items, [s.id]: { ...prev, ...s, quick: true } } } }
    return { quick: { ...st.quick, cards: { ...st.quick.cards, [s.id]: s } } }
  })
  persistQuick()
}

type QuickPage = { items: QuickChat[]; nextCursor: string | null; profile: QuickProfile; gateway: boolean }
const QUICK_PAGE = 50
let quickPaged = false // an older page of the feed was loaded
/** The feed's newest page; merges into what is loaded (older pages scrolled in stay). An older backend: 404, empty feed. */
export async function loadQuick(quiet = false) {
  try {
    const r = await track(api<QuickPage>(`/api/quick?limit=${QUICK_PAGE}`), quiet)
    r.items.forEach((x) => markQuick(x.id))
    // Like the board: once older pages were scrolled in, the newest page merges in and the cursor stays.
    set((st) => {
      const fresh = Object.fromEntries(r.items.map((x) => [x.id, x]))
      const keep = Object.fromEntries(Object.entries(st.quick.items).filter(([id]) => quickPaged || id.startsWith('local:')))
      return { quick: { ...st.quick, items: { ...keep, ...fresh }, nextCursor: quickPaged ? st.quick.nextCursor : r.nextCursor, profile: r.profile, loaded: true } }
    })
    persistQuick()
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) { set((st) => ({ quick: { ...st.quick, loaded: true } })); return }
    set((st) => ({ quick: { ...st.quick, loaded: true } }))
    handle(err, true)
  }
}

/** Older messages of the feed (scrolled to its top). */
export async function loadMoreQuick() {
  const cursor = state.quick.nextCursor
  if (!cursor || state.quick.loadingMore) return
  set((st) => ({ quick: { ...st.quick, loadingMore: true } }))
  try {
    const r = await track(api<QuickPage>(`/api/quick?limit=${QUICK_PAGE}&before=${encodeURIComponent(cursor)}`))
    r.items.forEach((x) => markQuick(x.id))
    quickPaged = true
    set((st) => ({ quick: { ...st.quick, items: { ...Object.fromEntries(r.items.map((x) => [x.id, x])), ...st.quick.items }, nextCursor: r.nextCursor } }))
    persistQuick()
  } catch (err) { handle(err, true) } finally { set((st) => ({ quick: { ...st.quick, loadingMore: false } })) }
}

let localId = 0
/**
 * A message in the Chat tab: its own Hermes session (POST /api/quick). It shows at once as "sending";
 * the backend's entry replaces it. Returns the entry, or null when it was not delivered (the composer
 * keeps the text).
 */
export async function sendQuick(msg: OutgoingMessage): Promise<QuickChat | null> {
  const id = `local:${++localId}`
  const ts = Date.now() / 1000
  const text = msg.text || (msg.audio ? t('🎙 Sprachnachricht …') : '')
  const placeholder: QuickChat = {
    id, title: text.slice(0, 70), source: 'chat', system: false, column: 'doing', autoColumn: 'doing', override: false, running: true,
    activity: '', initialPrompt: text, createdAt: ts, updatedAt: ts, messageCount: 0, test: false, pending: [], paseo: [], paseoNote: '',
    quick: true, message: { text, ts, attachments: [], outbox: { id: null, status: 'sending' } }, replies: 0, lastReplyAt: null, participants: [],
  }
  set((st) => ({ quick: { ...st.quick, items: { ...st.quick.items, [id]: placeholder } } }))
  const drop = () => set((st) => { const items = { ...st.quick.items }; delete items[id]; return { quick: { ...st.quick, items } } })
  try {
    const { item } = await api<{ item: QuickChat }>('/api/quick', { method: 'POST', json: e2eTest ? { ...msg, test: true } : msg, timeoutMs: msg.audio ? 300_000 : 120_000 })
    drop()
    putQuick(item)
    return item
  } catch (err) {
    drop()
    if (err instanceof Unauthorized) { handle(err); return null }
    toast(`${t('Nachricht nicht zugestellt')}: ${err instanceof Error ? err.message : String(err)}`, 'error')
    return null
  }
}

// ---------- thread ----------
function withPending(id: string, messages: ThreadMessage[]) {
  const p = state.pendingFirst
  if (!p || p.id !== id) return messages
  if (messages.some((m) => m.role === 'user')) { set({ pendingFirst: null }); return messages }
  return [{ role: 'user' as const, text: p.text, ts: p.ts }, ...messages]
}

/**
 * Opens a thread with what the cache has (rendered in the first frame), then refreshes it.
 * `highlight`: a search hit's message id; the thread loads back to it (?around=) and the pane scrolls
 * to it and marks it.
 */
export async function openThread(id: string | null, opts: { highlight?: number } = {}) {
  const highlight = id && opts.highlight != null ? { id, msgId: opts.highlight } : null
  if (id && id === state.openId) {
    if (!highlight) { refreshThread(id, true); return }
    set({ highlight })
    // Not loaded yet: a fresh window back to the hit replaces the loaded one.
    const loaded = state.messages.some((m) => m.id === highlight.msgId)
    if (!loaded) loadedThread = null
    await refreshThread(id, true, loaded ? undefined : highlight.msgId)
    return
  }
  const cached = id ? readCache<ThreadMessage[]>(threadKey(id))?.data : undefined
  loadedThread = null
  set({ openId: id, messages: id && cached ? withPending(id, cached) : [], loadingThread: !!id && !cached, hasMoreOlder: false, loadingOlder: false, highlight, streaming: state.streaming?.id === id ? state.streaming : null })
  // Only a thread without a cached copy shows the progress bar (and the pane's spinner) while it loads.
  if (id) await refreshThread(id, !!cached, highlight?.msgId)
}

export const clearHighlight = () => { if (state.highlight) set({ highlight: null }) }

// The thread whose first window has landed (openThread resets it): until then a fresh window replaces
// whatever is there (a cached copy) and its hasMore counts.
let loadedThread: string | null = null

/** A window from the backend (thread refresh, send, outbox action) into the open thread, or the cache. */
function applyWindow(id: string, messages: ThreadMessage[], hasMore: boolean) {
  if (state.openId !== id) { persistThread(id, messages); return }
  const first = loadedThread !== id
  loadedThread = id
  const w = mergeWindow(state.messages, messages, hasMore, { first, hasMoreOlder: state.hasMoreOlder })
  set({ messages: withPending(id, w.messages), hasMoreOlder: w.hasMoreOlder, loadingThread: false })
  persistThread(id, state.messages)
}

/**
 * quiet: a background refresh (live reload events, catch-up, prefetch) without the progress bar.
 * The deadline bounds a hung transport: the pane's spinner (loadingThread) always ends.
 * around: a message id the window has to reach back to (a search hit).
 */
export async function refreshThread(id: string, quiet = false, around?: number) {
  try {
    const q = around != null ? `?around=${around}` : ''
    const { session, messages, hasMore } = await track(deadline(api<{ session: Session; messages: ThreadMessage[]; hasMore?: boolean }>(`/api/sessions/${encodeURIComponent(id)}${q}`)), quiet)
    upsert(session)
    applyWindow(id, messages, !!hasMore)
  } catch (err) {
    // Another thread opened meanwhile: its own request ends its spinner (openThread reset it if cached).
    if (state.openId === id) set({ loadingThread: false })
    handle(err, true)
  }
}

/**
 * Scrolled to the top of the open thread: fetch the next older page and prepend it. The list keeps
 * the visible messages where they are; `beforePrepend` runs right before the page lands, when what the
 * user sees is final (they may have scrolled while it loaded).
 */
export async function loadOlderMessages(id: string, beforePrepend?: () => void) {
  if (state.openId !== id || state.loadingOlder || !state.hasMoreOlder) return
  const oldest = oldestId(state.messages)
  if (oldest == null) return
  set({ loadingOlder: true })
  try {
    const { messages, hasMore } = await deadline(api<{ messages: ThreadMessage[]; hasMore: boolean }>(`/api/sessions/${encodeURIComponent(id)}/messages?before=${oldest}`))
    // Another thread, or a refresh replaced the window meanwhile: this page no longer joins up.
    if (state.openId !== id || oldestId(state.messages) !== oldest) { if (state.openId === id) set({ loadingOlder: false }); return }
    beforePrepend?.()
    set({ messages: prependPage(state.messages, messages), hasMoreOlder: hasMore, loadingOlder: false })
  } catch (err) {
    if (state.openId === id) set({ loadingOlder: false })
    handle(err, true)
  }
}

/** Long-press / warm-up: loads a thread into the cache without opening it. */
export function prefetchThread(id: string) {
  if (!readCache(threadKey(id))) refreshThread(id, true)
}

// Automated E2E runs mark their chats as "TEST · …" (web: localStorage hk_e2e_test). Dev builds only:
// start Metro with EXPO_PUBLIC_E2E_TEST=1.
const e2eTest = __DEV__ && process.env.EXPO_PUBLIC_E2E_TEST === '1'

export async function createChat(msg: OutgoingMessage) {
  const { session } = await api<{ session: Session }>('/api/sessions', { method: 'POST', json: e2eTest ? { ...msg, test: true } : msg, timeoutMs: 120_000 })
  upsert(session)
  countsSoon() // its label's chip counts it (the live event may come after this answer)
  if (!msg.draft) set({ pendingFirst: { id: session.id, text: msg.text || (msg.audio ? '🎙 Sprachnachricht …' : ''), ts: Date.now() / 1000 } })
  return session
}

export async function sendMessage(id: string, msg: OutgoingMessage) {
  let res: { session: Session; messages?: ThreadMessage[]; hasMore?: boolean; voice?: { transcribed: boolean; error?: string } }
  try {
    // A voice message is transcribed before it is sent: give Hermes' speech-to-text time.
    res = await api(`/api/sessions/${encodeURIComponent(id)}/messages`, { method: 'POST', json: msg, timeoutMs: msg.audio ? 300_000 : 120_000 })
  } catch (err) {
    if (err instanceof Unauthorized) { handle(err); return null }
    toast(`${t('Nachricht nicht zugestellt')}: ${err instanceof Error ? err.message : String(err)}`, 'error')
    refreshThread(id, true)
    return null
  }
  if (res.voice && !res.voice.transcribed) toast(`${t('Sprachnachricht nicht transkribiert – als Audiodatei gesendet')}${res.voice.error ? `: ${res.voice.error}` : ''}`, 'error')
  if (res.session && res.session.id !== id) { remove(id); upsert(res.session); return res.session.id }
  if (res.session) upsert(res.session)
  if (res.messages) applyWindow(id, res.messages, !!res.hasMore)
  return id
}

export async function respond(id: string, body: { promptId: string; choice?: string; answer?: string; answers?: string[] }) {
  try {
    const res = await api<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}/respond`, { method: 'POST', json: body })
    if (res.session) upsert(res.session)
    loadInbox(true)
    return true
  } catch (err) { handle(err); refreshThread(id, true); return false }
}

export async function interrupt(id: string) {
  try { await api(`/api/sessions/${encodeURIComponent(id)}/interrupt`, { method: 'POST' }); toast(t('Stopp gesendet')) } catch (err) { handle(err) }
}

export async function setColumn(id: string, column: Column | 'auto') {
  try {
    const res = await api<{ session: Session | null; removed?: string; replaced?: string }>(`/api/sessions/${encodeURIComponent(id)}/column`, { method: 'POST', json: { column } })
    if (res.removed || res.replaced) remove((res.removed || res.replaced)!)
    if (res.session) upsert(res.session)
  } catch (err) { handle(err); loadSessions(false, false, true) }
}

export async function retryOutbox(sessionId: string, outboxId: string, retry = true) {
  try {
    const res = await api<{ session: Session; messages: ThreadMessage[]; hasMore?: boolean }>(`/api/outbox/${outboxId}${retry ? '/retry' : ''}`, { method: retry ? 'POST' : 'DELETE' })
    if (res.session) upsert(res.session)
    applyWindow(sessionId, res.messages, !!res.hasMore)
  } catch (err) { handle(err); refreshThread(sessionId, true) }
}

/** The "new chat" model picker's list (Hermes' model.options; 503 while the gateway is offline). */
export async function modelOptions() {
  return api<ModelOptions>('/api/models', { timeoutMs: 70_000 })
}

export type SearchHit = { session: Session & { archived?: boolean }; hit?:{ msgId: number; role: string; ts: number; snippet: string; hits: number } }
export async function searchChats(q: string) {
  const r = await api<{ q: string; title: SearchHit[]; content: SearchHit[] }>(`/api/search?q=${encodeURIComponent(q)}`)
  for (const h of [...r.title, ...r.content]) if (h.session.quick) markQuick(h.session.id)
  return r
}

// Paseo: agents per chat and their transcripts, cached like threads (screen state, not the store).
export const cachedPaseoAgents = (sessionId: string) => readCache<PaseoAgent[]>(`paseo:agents ${sessionId}`)?.data ?? null
export const cachedPaseoTimeline = (agentId: string) => readCache<PaseoItem[]>(`paseo:timeline ${agentId}`)?.data ?? null
/** quiet: cached agents are on screen already, the refresh does not show the progress bar. */
export async function paseoAgents(sessionId: string, quiet = false) {
  const r = await track(api<{ agents: PaseoAgent[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/paseo`), quiet)
  writeCache(`paseo:agents ${sessionId}`, r.agents)
  return r
}
/** quiet: the 3-second poll of a running agent does not light up the progress bar each time. */
export async function paseoTimeline(agentId: string, quiet = false) {
  const req = api<{ items: PaseoItem[]; agent?: PaseoAgent }>(agentTimelinePath(agentId))
  const r = await track(req, quiet)
  writeCache(`paseo:timeline ${agentId}`, trimMessages(r.items))
  return r
}

// ---------- inbox ----------
export async function loadInbox(quiet = false) {
  try {
    const r = await track(api<{ open: OpenItem[]; items: InboxItem[]; unread: number; paseo: { connected: boolean; canRespond: boolean } }>('/api/inbox'), quiet)
    for (const x of [...r.open, ...r.items]) if (x.quick) markQuick(x.sessionId)
    set({ inbox: { ...r, loaded: true } })
    persistInbox()
  } catch (err) { handle(err, true) }
}
export async function markRead(ids: string[] | 'all') {
  if (ids !== 'all' && !ids.length) return
  set((st) => ({ inbox: { ...st.inbox, items: st.inbox.items.map((x) => (ids === 'all' || ids.includes(x.id) ? { ...x, read: true } : x)) } }))
  try {
    const r = await api<{ unread: number }>('/api/inbox/read', { method: 'POST', json: { ids } })
    set((st) => ({ inbox: { ...st.inbox, unread: r.unread } }))
  } catch (err) { handle(err) }
}
export async function respondPaseo(agentId: string, requestId: string, decision: 'allow' | 'deny', message?: string) {
  try {
    await api(`/api/paseo/agents/${agentId}/permissions/${encodeURIComponent(requestId)}`, { method: 'POST', json: { decision, ...(message ? { message } : {}) } })
    toast(decision === 'allow' ? t('Paseo-Freigabe erteilt') : t('Paseo-Freigabe abgelehnt'), 'success')
    loadInbox(true)
    return true
  } catch (err) { handle(err); loadInbox(true); return false }
}
export const badgeCount = (st = state) => st.inbox.open.length + st.inbox.unread

const KIND_LABEL: Record<string, string> = {
  approval: 'Freigabe nötig', clarify: 'Rückfrage von Hermes', permission: 'Paseo-Agent braucht eine Freigabe',
  done: 'Fertig', error: 'Fehler', 'paseo-done': 'Paseo-Agent fertig', 'paseo-error': 'Paseo-Agent mit Fehler', 'paseo-limit': 'Paseo-Agent hat ein Limit erreicht',
  automation: 'Automation',
}
export const kindLabel = (k: string) => t(KIND_LABEL[k] || k)
const SOURCE_LABEL: Record<string, string> = { hermes: 'Hermes', paseo: 'Paseo', cron: 'Cron', webhook: 'Webhook', notify: 'Notify', plugin: 'Plugin' }
export const sourceLabel = (s: string) => SOURCE_LABEL[s] || s
/** What a notification or toast says about an entry: automations by result and group, chats by kind. */
export function inboxItemLabel(item: InboxItem) {
  if (item.kind !== 'automation') return { label: kindLabel(item.kind), title: item.source === 'paseo' && item.agentTitle ? item.agentTitle : item.title || 'Hermes' }
  const failed = item.status === 'error'
  return { label: `${sourceLabel(item.source)} · ${item.group || item.title || ''}`.replace(/ · $/, ''), title: failed ? `${t('Fehler')}: ${item.title || item.text}` : item.title || item.text }
}


// ---------- projects and labels (ADR 0024) ----------
// A project is a Hermes profile: switching it is backend-wide (every device follows the `profile` event).
// A label is a Hermes project inside it; the board's chip bar filters by labels (OR), on the server, so a
// filtered column also finds older chats that are not loaded yet.
// Labels are kept per Bereich (ADR 0025), so is the board's label filter.
const scopeOf = (l: Pick<LabelList, 'profile' | 'bereich'>) => `${l.profile || 'default'}${l.bereich ? `|${l.bereich}` : ''}`
const filterKey = (scope: string) => `hk_labels:${scope}`
export const inFilter = (s: Pick<Session, 'label' | 'agent'>, filter = state.labelFilter, agents = state.agentFilter) =>
  (!filter.length || filter.includes(s.label || DEFAULT_LABEL)) && (!agents.length || !s.agent || agents.includes(s.agent))
/** The board's cards under the chip filters (at once, before the filtered reload is back). */
export function useBoardSessions() {
  const sessions = useStore((s) => s.sessions)
  const filter = useStore((s) => s.labelFilter)
  const agents = useStore((s) => s.agentFilter)
  return useMemo(() => (filter.length || agents.length ? Object.fromEntries(Object.entries(sessions).filter(([, x]) => inFilter(x, filter, agents))) : sessions), [sessions, filter, agents])
}

export async function loadLabels() {
  try {
    const r = await api<Partial<LabelList> & { counts?: Record<string, number> }>('/api/labels?counts=1')
    // An older backend without labels answers {}: only Default then, nothing to filter.
    const list: LabelList = { supported: !!r.supported && Array.isArray(r.labels), labels: Array.isArray(r.labels) ? r.labels : [], profile: r.profile || '', bereich: r.bereich }
    const counts = r.counts || {}
    const switched = scopeOf(list) !== scopeOf(state.labels)
    set({ labels: list, labelCounts: counts })
    if (switched) await restoreFilter(scopeOf(list))
    // A deleted label leaves the filter (here or on another device): drop it and show the rest.
    else if (state.labelFilter.some((id) => !list.labels.some((l) => l.id === id))) setLabelFilter(state.labelFilter.filter((id) => list.labels.some((l) => l.id === id)))
  } catch (err) { handle(err, true) }
}
let countsTimer: ReturnType<typeof setTimeout> | undefined
const countsSoon = () => { clearTimeout(countsTimer); countsTimer = setTimeout(loadLabels, 1500) }

async function restoreFilter(scope: string) {
  const saved = JSON.parse((await AsyncStorage.getItem(filterKey(scope))) || '[]') as string[]
  const filter = saved.filter((id) => state.labels.labels.some((l) => l.id === id))
  if (filter.join() === state.labelFilter.join()) return
  set({ labelFilter: filter })
  loadSessions(false, true, true)
}
export function setLabelFilter(ids: string[]) {
  set({ labelFilter: ids, nextCursor: null, loadingMore: false })
  AsyncStorage.setItem(filterKey(scopeOf(state.labels)), JSON.stringify(ids))
  loadSessions(false, true)
}
export const toggleLabelFilter = (id: string) => setLabelFilter(state.labelFilter.includes(id) ? state.labelFilter.filter((x) => x !== id) : [...state.labelFilter, id])
export function setAgentFilter(names: string[]) {
  set({ agentFilter: names, nextCursor: null, loadingMore: false })
  loadSessions(false, true)
}
export const toggleAgentFilter = (name: string) => setAgentFilter(state.agentFilter.includes(name) ? state.agentFilter.filter((x) => x !== name) : [...state.agentFilter, name])

export async function createLabel(body: { name: string; color: LabelColor; folder?: string }) {
  const { label } = await api<{ label: Label }>('/api/labels', { method: 'POST', json: body, timeoutMs: 30_000 })
  await loadLabels()
  return label
}
export async function updateLabel(id: string, patch: { name?: string; color?: LabelColor }) {
  await api(`/api/labels/${encodeURIComponent(id)}`, { method: 'PATCH', json: patch, timeoutMs: 30_000 })
  await loadLabels()
}
export async function deleteLabel(id: string) {
  await api(`/api/labels/${encodeURIComponent(id)}`, { method: 'DELETE', timeoutMs: 30_000 })
  await Promise.all([loadLabels(), loadSessions(false, false, true)])
}

export async function loadProfiles() {
  try {
    const r = await api<Partial<ProfileList>>('/api/profiles', { timeoutMs: 30_000 })
    // An older backend without projects answers {}: shown as "needs a newer Hermes" in Settings.
    const profiles: ProfileList = Array.isArray(r.profiles) ? { supported: !!r.supported, active: r.active || '', profiles: r.profiles, bereich: r.bereich } : { supported: false, active: '', profiles: [] }
    set((st) => ({ profiles, avatarRev: st.avatarRev + 1 }))
  } catch (err) { handle(err, true) }
}
/** The logo's URL; `v` changes with every profile list, so a new logo is not served from the media cache. */
export const profileAvatarUrl = (name: string, v: number) => `/api/profiles/${encodeURIComponent(name)}/avatar?v=${v}`
export const profileDetail = (name: string) => api<ProfileDetail>(`/api/profiles/${encodeURIComponent(name)}`, { timeoutMs: 30_000 })

/** A new agent (Hermes profile) in a Bereich. setup: start the guided chat that writes its SOUL.md. */
export async function createProject(body: { name: string; description?: string; avatar?: string | null; setup?: boolean; bereich?: string }) {
  const r = await api<{ name: string; sessionId?: string }>('/api/profiles', { method: 'POST', json: body, timeoutMs: 120_000 })
  await Promise.all([loadProfiles(), loadBereiche()])
  return r
}
export async function updateProject(name: string, patch: { description?: string; soul?: string; bereich?: string }) {
  await api(`/api/profiles/${encodeURIComponent(name)}`, { method: 'PATCH', json: patch, timeoutMs: 30_000 })
  await loadProfiles()
}
/** data: a data URL (PNG, JPEG or WebP up to 2 MB), null removes the logo. */
export async function setProjectAvatar(name: string, data: string | null) {
  await api(`/api/profiles/${encodeURIComponent(name)}/avatar`, { method: 'PUT', json: data ? { data } : { clear: true }, timeoutMs: 60_000 })
  await loadProfiles()
}
export async function switchProject(name: string) {
  if (name === state.profiles?.active) return
  try {
    await track(api('/api/profiles/active', { method: 'POST', json: { name }, timeoutMs: 60_000 }))
    await onProjectSwitched(name)
  } catch (err) { handle(err) }
}
// The backend now serves another Bereich (or lead agent): nothing of the old one may stay on screen.
let switchedTo = ''
async function onProjectSwitched(name: string, bereich = '') {
  const key = `${name}|${bereich}`
  if (switchedTo === key) return
  switchedTo = key
  set((st) => ({
    sessions: {}, nextCursor: null, openId: null, messages: [], streaming: null, pendingFirst: null, labelCounts: {}, agentFilter: [],
    inbox: { ...st.inbox, open: [], items: [], unread: 0 }, quick: NO_QUICK, groups: { supported: st.groups.supported, rooms: [] },
    profiles: st.profiles && { ...st.profiles, active: name, profiles: st.profiles.profiles.map((p) => ({ ...p, active: p.name === name })) },
  }))
  await Promise.all([loadLabels(), loadProfiles(), loadBereiche()])
  await resync()
  switchedTo = ''
  toast(`${t('Bereich')}: ${state.agents ? (state.agents.bereich.id === 'general' ? t('Allgemein') : state.agents.bereich.name) : name}`, 'success')
}

// ---------- Bereiche, agents, routines, group chats (ADR 0025) ----------
const json = (method: string, body?: unknown) => ({ method, ...(body ? { json: body } : {}), timeoutMs: 60_000 })
export async function loadBereiche() {
  try {
    const [b, a] = await Promise.all([
      api<Partial<BereichList>>('/api/bereiche', { timeoutMs: 30_000 }),
      api<Partial<AgentList>>('/api/agents', { timeoutMs: 30_000 }),
    ])
    // An older backend answers {} (or 404): no Bereiche, the app works with the one profile it serves.
    set({ bereiche: Array.isArray(b.bereiche) ? { active: b.active || '', bereiche: b.bereiche } : null, agents: Array.isArray(a.agents) ? (a as AgentList) : null })
    if (Array.isArray(a.agents)) loadGroups()
  } catch { set({ bereiche: null, agents: null }) }
}
export async function switchBereich(id: string) {
  if (id === state.bereiche?.active) return
  try {
    await track(api('/api/bereiche/active', json('POST', { id })))
    await onProjectSwitched(state.profiles?.active || '', id)
  } catch (err) { handle(err) }
}
export async function createBereich(name: string) {
  const r = await api<{ bereich: { id: string } }>('/api/bereiche', json('POST', { name }))
  await loadBereiche()
  return r.bereich
}
export async function updateBereich(id: string, patch: { name?: string; lead?: string }) {
  await api(`/api/bereiche/${encodeURIComponent(id)}`, json('PATCH', patch))
  await Promise.all([loadBereiche(), loadProfiles()])
}
export async function deleteBereich(id: string) {
  await api(`/api/bereiche/${encodeURIComponent(id)}`, json('DELETE'))
  await Promise.all([loadBereiche(), loadProfiles()])
}
/** An agent's "Bot Chat" (where other agents reach it with message_agent), made on first use. */
export async function openBotChat(agent: string) {
  const { id } = await api<{ id: string }>(`/api/agents/${encodeURIComponent(agent)}/bot-chat`, json('POST'))
  loadBereiche()
  return id
}
const routinesUrl = (agent: string, job?: string) => `/api/agents/${encodeURIComponent(agent)}/routines${job ? `/${encodeURIComponent(job)}` : ''}`
export const loadRoutines = (agent: string) => api<{ jobs: Routine[] }>(routinesUrl(agent), { timeoutMs: 30_000 }).then((r) => r.jobs)
export const addRoutine = (agent: string, body: { name: string; schedule: string; prompt: string; botChat: boolean }) => api(routinesUrl(agent), json('POST', body))
export const setRoutine = (agent: string, job: string, action: 'pause' | 'resume') => api(routinesUrl(agent, job), json('POST', { action }))
export const removeRoutine = (agent: string, job: string) => api(routinesUrl(agent, job), json('DELETE'))

export async function loadGroups() {
  try {
    const r = await api<{ supported?: boolean; rooms?: GroupRoom[] }>('/api/groups', { timeoutMs: 30_000 })
    set({ groups: { supported: !!r.supported, rooms: Array.isArray(r.rooms) ? r.rooms : [] } })
  } catch { set({ groups: { supported: false, rooms: [] } }) }
}
export async function createGroup(body: { name: string; members: string[] }) {
  const r = await api<{ room: GroupRoom }>('/api/groups', json('POST', body))
  await loadGroups()
  return r.room
}
const groupUrl = (id: string, sub = '') => `/api/groups/${encodeURIComponent(id)}${sub}`
export const groupLog = (id: string, since: number) => api<{ events: GroupEvent[]; latest_seq: number }>(`${groupUrl(id)}?since=${since}`, { timeoutMs: 30_000 })
export const sendGroup = (id: string, text: string) => api(groupUrl(id, '/messages'), json('POST', { text }))
export const stopGroup = (id: string) => api(groupUrl(id, '/stop'), json('POST'))
export async function renameGroup(id: string, name: string) { await api(groupUrl(id), json('PATCH', { name })); await loadGroups() }
export async function disbandGroup(id: string) { await api(groupUrl(id), json('DELETE')); await loadGroups() }

// ---------- live events ----------
// The stream itself (heartbeat watchdog, jittered reconnects) is shared/live-stream.ts inside the
// transport; here: what each event changes, and one catch-up whenever events may have been missed.
let stopStream: (() => void) | null = null
let reloadTimer: ReturnType<typeof setTimeout> | undefined
/** When the stream last delivered anything (hello, ping, an event) and the heartbeat it announced. */
let lastEventAt = 0
let heartbeatMs = DEFAULT_HEARTBEAT_MS

function stopEvents() { stopStream?.(); stopStream = null; set({ live: false }) }

export function connectEvents() {
  stopEvents()
  const b = getBackend()
  if (!b) return
  // A reopened stream catches up; a hello with a new boot id too, unless that stream's open already did.
  const gate = new ResyncGate()
  lastEventAt = Date.now()
  stopStream = b.events('/api/events', (name, data) => {
    lastEventAt = Date.now()
    let d: any
    try { d = JSON.parse(data) } catch { return }
    switch (name) {
      case 'hello': {
        const h = d as Hello
        heartbeatMs = h.heartbeatMs || DEFAULT_HEARTBEAT_MS
        if (gate.hello(h.bootId)) resync()
        checkBuild(h.build)
        break
      }
      case 'ping': break
      case 'session':
        if ((d as Session).system && !state.system && !state.sessions[d.id]) return
        if (!state.sessions[d.id]) { if (!inFilter(d)) return; countsSoon() }
        upsert(d)
        break
      case 'removed': remove(d.id); break
      // A Chat-tab session changed (ADR 0022): its feed entry, never a board card.
      case 'quick': putQuick(d as QuickChat); break
      case 'gateway': set({ gateway: d.connected }); break
      // Skills or MCP servers changed (an edit here, an agent, a hand edit): the library tab refetches.
      case 'library': emitLibraryEvent(d); break
      case 'inbox':
        for (const x of d.open as OpenItem[]) if (x.quick) markQuick(x.sessionId)
        set((st) => ({ inbox: { ...st.inbox, open: d.open, unread: d.unread } })); persistInbox(); break
      case 'inbox-item': {
        const item = d as InboxItem
        if (item.quick) markQuick(item.sessionId)
        const known = state.inbox.items.some((x) => x.id === item.id)
        set((st) => ({ inbox: { ...st.inbox, items: known ? st.inbox.items.map((x) => (x.id === item.id ? item : x)) : [item, ...st.inbox.items] } }))
        if (!known) onNewInboxItem(item)
        persistInbox()
        break
      }
      case 'inbox-read': {
        const ids = d.ids as string[] | 'all'
        set((st) => ({ inbox: { ...st.inbox, items: st.inbox.items.map((x) => (ids === 'all' || ids.includes(x.id) ? { ...x, read: true } : x)) } }))
        persistInbox()
        break
      }
      // Plugins: the catalog changed (switched on/off, status), or a plugin's items: mounted views refetch.
      case 'plugins': loadPlugins(); break
      // Projects and labels (ADR 0024): another device or Hermes changed them, or the project switched.
      case 'labels': loadLabels(); break
      case 'profiles': loadProfiles(); loadBereiche(); break
      // Another Bereich or lead: start over. The same one with other agents: their chats join the board.
      case 'profile':
        if (scopeOf({ profile: d.active, bereich: d.bereich }) !== scopeOf(state.labels)) onProjectSwitched(d.active, d.bereich)
        else { loadBereiche(); loadSessions(false, false, true) }
        break
      case 'agents': loadBereiche(); break
      case 'groups': loadGroups(); set((st) => ({ groupsRev: st.groupsRev + 1 })); break
      case 'plugin':
        if (typeof d?.plugin !== 'string') return
        bumpPlugin(d.plugin)
        break
      case 'delta':
        set((st) => ({ streaming: { id: d.id, text: (st.streaming && st.streaming.id === d.id ? st.streaming.text : '') + d.text } }))
        break
      case 'message': {
        // Not open: keep a cached copy of that chat current, so opening it shows the new message at once.
        if (d.id !== state.openId) {
          const cached = readCache<ThreadMessage[]>(threadKey(d.id))
          if (cached) persistThread(d.id, [...cached.data, d.message])
          return
        }
        set((st) => ({ messages: [...st.messages, d.message] }))
        persistThread(d.id, state.messages)
        break
      }
      case 'reload':
        if (d.final && state.streaming?.id === d.id) set({ streaming: null })
        if (d.id !== state.openId) return
        clearTimeout(reloadTimer)
        // Every tool call of a running chat sends one: refresh quietly, the new messages are the feedback.
        reloadTimer = setTimeout(() => refreshThread(d.id, true), 250)
        break
    }
  }, (open) => {
    set({ live: open })
    if (open) lastEventAt = Date.now()
    // After a reconnect: catch up on what the stream missed.
    if (open && gate.open()) resync()
  })
}

// Board, inbox, Chat tab, plugins and the open thread from scratch, quietly (the header shows the
// connection state). Coalesced: a trigger during a run queues exactly one more run.
let resyncing: Promise<void> | null = null
let resyncAgain = false
export function resync(): Promise<void> {
  // A missed `reload final` would leave a finished reply "streaming"; the thread refetch has the full text.
  set({ streaming: null })
  if (resyncing) { resyncAgain = true; return resyncing }
  resyncing = (async () => {
    do {
      resyncAgain = false
      const id = state.openId
      for (const p of state.plugins) bumpPlugin(p.id)
      await Promise.all([loadSessions(false, false, true), loadInbox(true), loadQuick(true), loadPlugins(), loadLabels(), id ? refreshThread(id, true) : null])
    } while (resyncAgain && state.auth === 'ok')
  })().finally(() => { resyncing = null })
  return resyncing
}

// ---------- a newer UI build ----------
// Plain web served by the backend only (ui-build.web.ts): a hint with a reload button. While the tab is
// hidden it reloads by itself, but only when nothing unsent would be lost (lib/unsent: keyed composer
// text is kept across the reload, attachments, voice notes and recordings are not). Once per build.
function checkBuild(build: string | null) {
  const nb = newerBuild(build, runningBuild, handledBuild())
  if (!nb || !servesThisUi(getBackend())) return
  if (state.newBuild !== nb) set({ newBuild: nb })
  if (AppState.currentState !== 'active') reloadForBuild(false)
}
/** force: the user pressed reload (the hint asks first if something unsent would be lost). */
export function reloadForBuild(force = true) {
  const nb = state.newBuild
  if (!nb || (!force && unsentState() === 'lost')) return
  markBuildHandled(nb)
  reloadPage()
}
export function dismissNewBuild() {
  if (state.newBuild) markBuildHandled(state.newBuild)
  set({ newBuild: null })
}

/** In the foreground: an in-app toast; in the background: a local system notification. */
function onNewInboxItem(item: InboxItem) {
  const { label, title } = inboxItemLabel(item)
  // The automation switches (Settings) apply to system notifications; the in-app toast always shows.
  if (appInBackground()) { if (wantsNotification(item)) notifyInboxItem(item, label, title); return }
  if ((item.kind === 'done' || item.kind === 'error') && item.sessionId && item.sessionId === state.openId) return
  const failed = item.kind.endsWith('error') || item.status === 'error'
  toast(label, failed ? 'error' : item.kind === 'done' || item.kind === 'paseo-done' || item.kind === 'automation' ? 'success' : 'info', item.sessionId, title, item.kind === 'automation' ? item.id : undefined)
}

// Coming back to the foreground: one catch-up, and a new stream if the old one died or went quiet
// while the app slept (a suspended app misses pings without noticing). The new stream's first open does
// not resync again (ResyncGate). Going to the background: a pending new UI build may reload now.
AppState.addEventListener('change', (s) => {
  if (s !== 'active') { if (state.newBuild) reloadForBuild(false); return }
  if (state.auth === 'offline' && !state.demo) { bootstrap(); return }
  if (state.auth !== 'ok') return
  if (!state.live || isQuiet(lastEventAt, heartbeatMs)) connectEvents()
  resync()
})

export { ApiError }
