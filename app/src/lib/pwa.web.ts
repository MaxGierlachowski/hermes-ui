// The web build as an installable app (PWA): service worker, the link the app was opened with,
// install prompt and Web Push. Not in the desktop app (Tauri has its own notifications and no install).
//
//   - Service worker: public/sw.js (app shell cache, push, notification clicks), registered at
//     {base}/sw.js (GitHub Pages: the site root) — the path of the old web UI's worker, so an installed
//     old PWA updates in place.
//   - Start link: #iroh=… pairs, #/inbox/… (a push notification) opens that route, ?compose= opens a new
//     chat with the composer prefilled (page-config.ts). A click on a notification while the app is open
//     arrives as a message from the worker.
//   - Web Push: the backend holds the VAPID keys (server/src/push.mjs); this side asks for permission
//     (from a click, which iOS requires), subscribes and reports whether the app is visible (no push
//     while you look at it).
import type { PushSettings } from '@shared/types'
import { api } from './connection'
import { isDesktop } from './desktop.web'
import { parseStartLink, type StartLink } from './page-config'

const supported = () => !isDesktop && typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !__DEV__
// Next to index.html; GitHub Pages keeps it one level up, at the site root (scripts/build-pages.mjs sets
// <meta name="hermes-ui-sw" content="../sw.js">), so installs from before the landing page keep their
// registration and with it their Web Push subscription.
const swUrl = () => new URL(document.querySelector('meta[name="hermes-ui-sw"]')?.getAttribute('content') || 'sw.js', document.baseURI).pathname

let registering: Promise<ServiceWorkerRegistration | null> | null = null
/** Registers sw.js once (idempotent); null where there is none (desktop app, dev server, private mode). */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!supported()) return Promise.resolve(null)
  return (registering ??= navigator.serviceWorker.register(swUrl()).catch(() => null))
}

let start: StartLink | null = null
/** What the URL asked for when the app opened; read once, then removed from the address bar. */
export function takeStartLink(): StartLink {
  if (!start) {
    start = typeof location === 'undefined' ? { pairLink: null, route: null, compose: null, clean: '' } : parseStartLink(location.href)
    if (start.clean && start.clean !== location.pathname + location.search + location.hash) history.replaceState(history.state, '', start.clean)
  }
  const s = start
  start = { ...s, pairLink: null, route: null, compose: null }
  return s
}

/** A notification click while the app is open, and pairing links opened into an open tab. */
export function onNavigateRequest(fn: (route: string) => void, onPairLink: (link: string) => void) {
  if (typeof window === 'undefined') return () => {}
  const onMessage = (e: MessageEvent) => { if (e.data?.type === 'hermes-ui:navigate' && typeof e.data.hash === 'string') fn(e.data.hash) }
  const onHash = () => {
    const l = parseStartLink(location.href)
    if (!l.pairLink && !l.route) return
    history.replaceState(history.state, '', l.clean)
    if (l.pairLink) onPairLink(l.pairLink)
    else if (l.route) fn(l.route)
  }
  navigator.serviceWorker?.addEventListener('message', onMessage)
  window.addEventListener('hashchange', onHash)
  return () => { navigator.serviceWorker?.removeEventListener('message', onMessage); window.removeEventListener('hashchange', onHash) }
}

// ---------- install ----------
type InstallEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }
let installEvent: InstallEvent | null = null
const installListeners = new Set<() => void>()
if (typeof window !== 'undefined' && !isDesktop) {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e as InstallEvent; installListeners.forEach((l) => l()) })
  window.addEventListener('appinstalled', () => { installEvent = null; installListeners.forEach((l) => l()) })
}
const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
export const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)
export const isStandalone = () => typeof window !== 'undefined' && (matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true)

/** How this browser installs the app: a prompt (Chrome, Edge, Android), by hand (Safari: Share → Add to Home Screen), or not at all. */
export type InstallState = 'installed' | 'prompt' | 'manual' | 'none'
export function installState(): InstallState {
  if (isDesktop || typeof window === 'undefined') return 'none'
  if (isStandalone()) return 'installed'
  if (installEvent) return 'prompt'
  return isIOS || /Safari\//.test(ua) && !/Chrome\/|Chromium\//.test(ua) ? 'manual' : 'none'
}
export const onInstallChange = (l: () => void) => { installListeners.add(l); return () => { installListeners.delete(l) } }
export async function promptInstall() {
  const e = installEvent
  if (!e) return false
  await e.prompt()
  const { outcome } = await e.userChoice
  if (outcome === 'accepted') installEvent = null
  installListeners.forEach((l) => l())
  return outcome === 'accepted'
}

// ---------- Web Push ----------
export type WebPushResult = 'on' | 'denied' | 'unavailable' | 'backend-missing' | 'needs-install'
const pushSupported = () => supported() && 'PushManager' in window && 'Notification' in window
const keyBytes = (b64: string) => {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(s, (c) => c.charCodeAt(0))
}
const keyText = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return null } }
const ready = async () => {
  await registerServiceWorker()
  return Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 6000))])
}

/** This browser's push subscription as the backend knows it (endpoint), or null. */
export async function webPushEndpoint(): Promise<string | null> {
  if (!pushSupported() || Notification.permission !== 'granted') return null
  try {
    const reg = await ready()
    const sub = await reg?.pushManager.getSubscription()
    if (!sub) return null
    const r = await api<{ subscriptions: { endpoint: string }[] }>('/api/push')
    return r.subscriptions.some((x) => x.endpoint === sub.endpoint) ? sub.endpoint : null
  } catch { return null }
}

/** Must run inside a click handler (iOS only shows the permission prompt for a user gesture). */
export async function enableWebPush(settings: Partial<PushSettings>): Promise<{ state: WebPushResult; endpoint?: string }> {
  if (!pushSupported()) return { state: isIOS && !isStandalone() ? 'needs-install' : 'unavailable' }
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') return { state: 'denied' }
  let publicKey: string
  try { publicKey = (await api<{ publicKey: string }>('/api/push')).publicKey } catch { return { state: 'backend-missing' } }
  const reg = await ready()
  if (!reg || !publicKey) return { state: 'unavailable' }
  let sub = await reg.pushManager.getSubscription()
  // A subscription made for another backend's key cannot be used: replace it.
  const key = sub?.options.applicationServerKey
  if (sub && key && keyText(key) !== publicKey) { await sub.unsubscribe(); sub = null }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) })
  const r = await api<{ endpoint: string }>('/api/push/subscribe', { method: 'POST', json: { subscription: sub.toJSON(), settings: { ...settings, tz: tz() } } })
  startPresence()
  return { state: 'on', endpoint: r.endpoint }
}

// "No push while the app is open and visible": the backend needs to know. Heartbeat while visible.
let presenceTimer: ReturnType<typeof setInterval> | undefined
let presenceOn = false
const reportPresence = (visible = document.visibilityState === 'visible') => { api('/api/push/presence', { method: 'POST', json: { visible } }).catch(() => {}) }
export function startPresence() {
  if (presenceOn || typeof document === 'undefined') return
  presenceOn = true
  const tick = () => {
    clearInterval(presenceTimer)
    reportPresence()
    if (document.visibilityState === 'visible') presenceTimer = setInterval(() => reportPresence(), 30_000)
  }
  document.addEventListener('visibilitychange', tick)
  window.addEventListener('pagehide', () => reportPresence(false))
  tick()
}
