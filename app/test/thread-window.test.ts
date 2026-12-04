// node --test (Node strips the types): merging thread windows and older pages (lib/thread-window.ts),
// and the server's paging as the demo backend does it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeWindow, oldestId, pageOf, prependPage } from '../src/lib/thread-window.ts'

type M = { id?: number; role: 'user' | 'assistant'; text: string }
const msgs = (from: number, to: number): M[] => Array.from({ length: to - from + 1 }, (_, i) => ({ id: from + i, role: (from + i) % 2 ? 'user' : 'assistant', text: `m${from + i}` }))
const ids = (list: { id?: number }[]) => list.map((m) => m.id ?? null)
const range = (list: { id?: number }[]) => [list[0]?.id, list.at(-1)?.id, list.length]

test('the first window replaces what is there (a cached copy) and its hasMore counts', () => {
  const w = mergeWindow(msgs(1, 300), msgs(241, 300), true, { first: true, hasMoreOlder: false })
  assert.deepEqual(range(w.messages), [241, 300, 60])
  assert.equal(w.hasMoreOlder, true)
})

test('a later window keeps the older messages the user scrolled to, and their hasMore', () => {
  const loaded = [...msgs(121, 180), ...msgs(181, 240)]
  const w = mergeWindow(loaded, msgs(185, 244), true, { first: false, hasMoreOlder: true })
  assert.deepEqual(range(w.messages), [121, 244, 124])
  assert.equal(w.hasMoreOlder, true)
  const done = mergeWindow(msgs(1, 60), msgs(5, 64), true, { first: false, hasMoreOlder: false })
  assert.deepEqual(range(done.messages), [1, 64, 64])
  assert.equal(done.hasMoreOlder, false)
})

test('a window that does not reach back to the loaded messages replaces them (no silent hole)', () => {
  const w = mergeWindow(msgs(1, 60), msgs(141, 200), true, { first: false, hasMoreOlder: false })
  assert.deepEqual(range(w.messages), [141, 200, 60])
  assert.equal(w.hasMoreOlder, true)
})

test('a window from further back than the loaded one (a search hit) replaces it', () => {
  const w = mergeWindow(msgs(141, 200), msgs(40, 200), true, { first: false, hasMoreOlder: true })
  assert.deepEqual(range(w.messages), [40, 200, 161])
})

test('messages without an id (outbox entries) come only from the fresh window', () => {
  const loaded: M[] = [...msgs(1, 10), { role: 'user', text: 'sending' }]
  const fresh: M[] = [...msgs(5, 11), { role: 'user', text: 'queued' }]
  const w = mergeWindow(loaded, fresh, false, { first: false, hasMoreOlder: false })
  assert.deepEqual(ids(w.messages), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, null])
  assert.equal(w.messages.at(-1)!.text, 'queued')
})

test('an older page goes in front, without doubling rows already loaded', () => {
  const list = prependPage(msgs(61, 120), msgs(1, 62))
  assert.deepEqual(range(list), [1, 120, 120])
  assert.equal(oldestId(list), 1)
  assert.equal(oldestId([{ role: 'user', text: 'x' }]), undefined)
})

test('pageOf pages like the server: latest window, before, around', () => {
  const all = msgs(1, 150)
  const latest = pageOf(all)
  assert.deepEqual([...range(latest.messages), latest.hasMore], [91, 150, 60, true])
  const p1 = pageOf(all, { before: 91 })
  assert.deepEqual([...range(p1.messages), p1.hasMore], [31, 90, 60, true])
  const p2 = pageOf(all, { before: 31 })
  assert.deepEqual([...range(p2.messages), p2.hasMore], [1, 30, 30, false])
  const far = pageOf(all, { around: 50 })
  assert.deepEqual([...range(far.messages), far.hasMore], [40, 150, 111, true])
  const start = pageOf(all, { around: 5 })
  assert.deepEqual([start.messages[0].id, start.hasMore], [1, false])
  assert.equal(pageOf(all, { around: 120 }).messages[0].id, 91)
  assert.deepEqual(pageOf(msgs(1, 3)), { messages: msgs(1, 3), hasMore: false })
})
