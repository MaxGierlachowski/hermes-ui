// Web: the build id compiled into this bundle (EXPO_PUBLIC_UI_BUILD, scripts/ui-build.mjs) against the
// one the backend announces in its hello. Only a plain browser tab on the backend's own origin is served
// by it; the desktop app ships its UI inside the app, a static host or an iroh pairing has its own builds.
import type { Backend } from './connection'
import { isDesktop } from './desktop.web'
import { restoreDrafts, stashDrafts } from './unsent'

const HANDLED = 'hermes-ui.reload-build'

const session = (() => { try { return typeof sessionStorage === 'undefined' ? null : sessionStorage } catch { return null } })()
// Drafts a reload for a new build stashed: back into the composers.
if (session) restoreDrafts(session)

export const runningBuild: string | null = process.env.EXPO_PUBLIC_UI_BUILD || null

export function servesThisUi(b: Backend | null) {
  if (isDesktop || !b || typeof location === 'undefined') return false
  try { return new URL(b.gateway.endpointId).origin === location.origin } catch { return false }
}

/** The build this tab last reloaded for or dismissed: it is not offered again. */
export const handledBuild = () => session?.getItem(HANDLED) ?? null
export const markBuildHandled = (build: string) => { session?.setItem(HANDLED, build) }

/** Reload, keeping the keyed composer drafts (lib/unsent). */
export function reloadPage() {
  if (session) stashDrafts(session)
  location.reload()
}
