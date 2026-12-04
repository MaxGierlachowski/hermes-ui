// A long thread is loaded in pages (server: GET /api/sessions/:id = the latest window + hasMore,
// ?around=<id> back to a search hit, /messages?before=<id> for older pages). Pure functions, no
// platform imports: the store merges with them, the demo backend pages with them, node --test runs them.
import type { ThreadMessage } from '@shared/types'

/** Messages per window and per older page (the server's THREAD_PAGE_SIZE). */
export const PAGE_SIZE = 60
/** Rows before a search hit in an ?around= window. */
export const AROUND_CONTEXT = 10

type Window = { messages: ThreadMessage[]; hasMoreOlder: boolean }

const firstId = (messages: ThreadMessage[]) => messages.find((m) => m.id != null)?.id

/** The oldest database id in the list (where the next older page starts), or undefined. */
export const oldestId = firstId

/**
 * A window from the backend (refresh, send, outbox action) into what the thread shows.
 *
 * - `first`: the thread's first window since it was opened: it replaces whatever is there (a cached
 *   copy) and its hasMore counts.
 * - Otherwise the older messages the user already scrolled to stay in front of it.
 * - A window that does not reach back to the loaded messages (more new rows than one window, e.g.
 *   after the device slept) would leave a silent hole: it replaces everything, with its own hasMore.
 *
 * Messages without an id (outbox entries, pending prompts) only ever come from the fresh window.
 */
export function mergeWindow(existing: ThreadMessage[], fresh: ThreadMessage[], hasMore: boolean, { first, hasMoreOlder }: { first: boolean; hasMoreOlder: boolean }): Window {
  const freshMin = firstId(fresh)
  const known = existing.filter((m) => m.id != null)
  if (first || !known.length) return { messages: fresh, hasMoreOlder: hasMore }
  if (freshMin == null) return { messages: fresh, hasMoreOlder }
  const gap = hasMore && known[known.length - 1].id! < freshMin
  if (gap || freshMin <= known[0].id!) return { messages: fresh, hasMoreOlder: hasMore }
  return { messages: [...known.filter((m) => m.id! < freshMin), ...fresh], hasMoreOlder }
}

/** An older page in front of what is loaded; rows the list already has (by id) are not doubled. */
export function prependPage(existing: ThreadMessage[], page: ThreadMessage[]) {
  const oldest = firstId(existing)
  return [...(oldest == null ? page : page.filter((m) => m.id == null || m.id < oldest)), ...existing]
}

/**
 * The server's paging over a whole transcript (oldest first), for the demo backend: the latest
 * `limit` messages, those before `before`, or, for `around` older than the latest window, from
 * AROUND_CONTEXT messages before it up to the newest.
 */
export function pageOf(all: ThreadMessage[], { before, around, limit = PAGE_SIZE }: { before?: number; around?: number; limit?: number } = {}) {
  const list = before != null ? all.filter((m) => m.id != null && m.id < before) : all
  let from = Math.max(0, list.length - limit)
  if (before == null && around != null && from > 0) {
    const hit = list.findIndex((m) => m.id != null && m.id >= around)
    if (hit >= 0 && hit < from) from = Math.max(0, hit - AROUND_CONTEXT)
  }
  return { messages: list.slice(from), hasMore: from > 0 }
}
