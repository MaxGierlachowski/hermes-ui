// Web / desktop variant of ThreadList.tsx: a plain scrolling <div> instead of a virtualised list, so
// scrolling is the browser's own (trackpad momentum, rubber band, scrollbar, PageUp/End), text can be
// selected across messages and ⌘F finds everything.
//
//   - flex-direction: column-reverse starts at the bottom and keeps the view anchored there while new
//     messages arrive, with no scroll-to-end code and no transform (an inverted RN list flips the
//     wheel direction on the web).
//   - content-visibility: auto lets the browser skip layout and paint of rows outside the viewport:
//     a 500-message thread costs about what the visible screen costs.
//   - A flexible spacer below the newest row keeps a short thread at the top.
//   - The first OPEN_ROWS rows render at once, older ones in idle chunks right after (DOM order is
//     newest first, so appending older rows adds them above without moving the view).
//   - Older pages (`older`): a sentinel above the oldest row loads the next page when it comes within
//     300 px, once the view has settled at the newest message or the user scrolled by hand (wheel,
//     touch, pointer, key). The first visible message keeps its place when the page lands.
//   - `focusKey` (a search hit): that row is rendered at once, scrolled into the middle and kept there
//     while the rows around it lay out.
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import type { ThreadMessage } from '@shared/types'
import { Spinner } from '@/components/ui/spinner'

// replies: the Chat tab's line under the first message ("3 Antworten", ADR 0022).
export type Row = { key: string; kind: 'msg'; m: ThreadMessage } | { key: string; kind: 'stream'; text: string } | { key: string; kind: 'prompts' } | { key: string; kind: 'replies'; n: number }
/** Paging back through a long thread (store.loadOlderMessages). `load` gets a hook that runs right before the page lands. */
export type OlderPages = { more: boolean; loading: boolean; load: (beforePrepend: () => void) => void }

const OPEN_ROWS = 40
const CHUNK = 120
// The view counts as settled at the newest message within this many px of the bottom.
const SETTLED_PX = 2

// The first row at least partly in view from the top, and where it is: the anchor that must not move
// when an older page lands above it.
function firstVisible(scroller: HTMLElement) {
  const top = scroller.getBoundingClientRect().top
  let best: { el: HTMLElement; top: number } | null = null
  for (const el of scroller.querySelectorAll<HTMLElement>('[data-row]')) {
    const r = el.getBoundingClientRect()
    if (r.bottom > top && (!best || r.top < best.top)) best = { el, top: r.top }
  }
  return best
}

export function ThreadList<R extends { key: string; kind: string }>({ rows, renderRow, footer, bottomInset = 0, padX = 16, older, focusKey }: { rows: R[]; renderRow: (r: R) => ReactElement; footer?: ReactElement; /** Room below the newest row (e.g. for a pill floating above the composer). */ bottomInset?: number; /** Side padding (the Chat tab: the page's PAGE_PAD). */ padX?: number; older?: OlderPages; /** A row to scroll into view (a search hit). */ focusKey?: string | null }) {
  const [limit, setLimit] = useState(OPEN_ROWS)
  useEffect(() => {
    if (limit >= rows.length) return
    const idle = (window.requestIdleCallback ?? ((f: () => void) => setTimeout(f, 16))) as (f: () => void) => number
    const id = idle(() => setLimit((l) => l + CHUNK))
    return () => (window.cancelIdleCallback ?? clearTimeout)(id)
  }, [limit, rows.length])
  const focusIndex = focusKey ? rows.findIndex((r) => r.key === focusKey) : -1
  const shownCount = Math.max(limit, focusIndex + 1)
  const shown = rows.length > shownCount ? rows.slice(0, shownCount) : rows
  const all = shown.length === rows.length

  const scroller = useRef<HTMLDivElement>(null)
  const sentinel = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ el: HTMLElement; top: number } | null>(null)
  const load = useRef(older?.load)
  load.current = older?.load
  const more = !!older?.more
  const loading = !!older?.loading
  const [armed, setArmed] = useState(false)

  // Arm loading older pages: at the newest message (not while a search hit is being shown), or by hand.
  useEffect(() => {
    const el = scroller.current
    if (armed || !more || !el) return
    const settled = () => { if (!focusKey && Math.abs(el.scrollTop) <= SETTLED_PX) setArmed(true) }
    const byHand = () => setArmed(true)
    const hand = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    el.addEventListener('scroll', settled, { passive: true })
    for (const e of hand) el.addEventListener(e, byHand, { passive: true })
    settled()
    return () => {
      el.removeEventListener('scroll', settled)
      for (const e of hand) el.removeEventListener(e, byHand)
    }
  }, [armed, more, focusKey])

  useEffect(() => {
    const el = scroller.current
    const s = sentinel.current
    if (!armed || !more || loading || !all || !el || !s) return
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      io.disconnect()
      load.current?.(() => { anchor.current = firstVisible(el) })
    }, { root: el, rootMargin: '300px 0px 0px 0px' })
    io.observe(s)
    return () => io.disconnect()
  }, [armed, more, loading, all])

  // The older page is in the DOM: move the view by exactly as much as the anchor moved (0 where the
  // browser's own anchoring already kept it).
  useLayoutEffect(() => {
    const a = anchor.current
    const el = scroller.current
    if (!a || loading || !el) return
    anchor.current = null
    if (a.el.isConnected) el.scrollTop += a.el.getBoundingClientRect().top - a.top
  }, [rows, loading])

  // A search hit: into the middle of the view, again for a few frames while the rows around it get
  // their real heights (content-visibility estimates the ones not painted yet).
  useEffect(() => {
    const el = scroller.current
    if (!focusKey || focusIndex < 0 || !el) return
    let frames = 0
    let raf = 0
    const step = () => {
      const row = [...el.querySelectorAll<HTMLElement>('[data-row]')].find((x) => x.dataset.row === focusKey)
      row?.scrollIntoView({ block: 'center' })
      if (++frames < 20) raf = requestAnimationFrame(step)
    }
    step()
    return () => cancelAnimationFrame(raf)
  }, [focusKey, focusIndex >= 0])

  return (
    <div ref={scroller} className="hk-thread" style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', display: 'flex', flexDirection: 'column-reverse', padding: `16px ${padX}px ${16 + bottomInset}px ${padX}px`, gap: 12, overscrollBehavior: 'contain' }}>
      {/* First in DOM = bottom on screen: takes the free space of a short thread, so it starts at the top (like the web UI); 0 once the thread scrolls. */}
      <div style={{ flex: '1 1 0px', minHeight: 0 }} aria-hidden />
      {shown.map((r) => (
        <div key={r.key} data-row={r.key} style={r.kind === 'msg' ? { contentVisibility: 'auto', containIntrinsicSize: 'auto 96px', flexShrink: 0 } : { flexShrink: 0 }}>
          {renderRow(r)}
        </div>
      ))}
      {all && footer}
      {all && more && (
        <div ref={sentinel} data-testid="load-older" style={{ display: 'flex', justifyContent: 'center', padding: '8px 0', flexShrink: 0 }}>
          <Spinner />
        </div>
      )}
    </div>
  )
}
