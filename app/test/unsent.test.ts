// node --test (Node strips the types): what a reload for a new UI build would lose (lib/unsent.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { composerId, draftText, dropComposer, reportComposer, restoreDrafts, setDraft, stashDrafts, unsentState } from '../src/lib/unsent.ts'

const memory = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) }, m }
}

test('keyed text survives a reload; attachments, voice notes, recordings and unkeyed text do not', () => {
  assert.equal(unsentState(), 'none')
  const a = composerId()
  const b = composerId()
  reportComposer(a, { text: 'half a thought', keyed: true, other: false })
  setDraft('chat-1', 'half a thought')
  assert.equal(unsentState(), 'kept')
  reportComposer(b, { text: '', keyed: true, other: true }) // an attached image
  assert.equal(unsentState(), 'lost')
  reportComposer(b, { text: 'typed', keyed: false, other: false })
  assert.equal(unsentState(), 'lost')
  dropComposer(b)
  assert.equal(unsentState(), 'kept')

  // The reload: stashed in the tab's storage, read back once on start.
  const store = memory()
  stashDrafts(store)
  setDraft('chat-1', '')
  assert.equal(draftText('chat-1'), undefined)
  restoreDrafts(store)
  assert.equal(draftText('chat-1'), 'half a thought')
  assert.equal(store.m.size, 0)
  restoreDrafts(store) // nothing left: no change
  assert.equal(draftText('chat-1'), 'half a thought')
  dropComposer(a)
  setDraft('chat-1', '')
  assert.equal(unsentState(), 'none')
})

test('a broken stash is dropped', () => {
  const store = memory()
  store.setItem('hermes-ui.drafts', '{not json')
  restoreDrafts(store)
  assert.equal(store.m.size, 0)
})
