// node --test (Node strips the types): where a tap on a notification leads, for the backend's push URLs
// and the app's own local notifications. An inbox entry id must never be opened as a chat.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTarget, targetUrl } from '../src/lib/notify-target.ts'

test('chat, inbox and entry routes', () => {
  assert.deepEqual(parseTarget('#/board/20261125_070000_ab12'), { tab: 'board', sessionId: '20261125_070000_ab12', itemId: null })
  assert.deepEqual(parseTarget('#/inbox/20261125_070000_ab12'), { tab: 'inbox', sessionId: '20261125_070000_ab12', itemId: null })
  assert.deepEqual(parseTarget('#/inbox'), { tab: 'inbox', sessionId: null, itemId: null })
  assert.deepEqual(parseTarget('#/board'), { tab: 'board', sessionId: null, itemId: null })
})

test('#/inbox/item/<id> is an inbox entry, not a session; ids are decoded', () => {
  const id = 'cron:job-disk:2026-11-25_07-00-00'
  assert.deepEqual(parseTarget(`#/inbox/item/${encodeURIComponent(id)}`), { tab: 'inbox', sessionId: null, itemId: id })
  assert.deepEqual(parseTarget('#/inbox/item/notify%3Aa%2Fb%7Cc'), { tab: 'inbox', sessionId: null, itemId: 'notify:a/b|c' })
  // Without an id there is nothing to focus: just the inbox.
  assert.deepEqual(parseTarget('#/inbox/item/'), { tab: 'inbox', sessionId: null, itemId: null })
  // A session that happens to be called "item" stays a session.
  assert.deepEqual(parseTarget('#/inbox/item'), { tab: 'inbox', sessionId: 'item', itemId: null })
  // On the board, item/ is not special.
  assert.equal(parseTarget('#/board/item%2Fx')?.sessionId, 'item/x')
})

test('full URLs, query strings and junk', () => {
  assert.deepEqual(parseTarget('https://ui.example/app/#/board/abc?confirm=p1&choice=once'), { tab: 'board', sessionId: 'abc', itemId: null })
  assert.equal(parseTarget('#/inbox/item/%E0%A4%A')?.itemId, '%E0%A4%A') // broken escape: kept as it is
  assert.equal(parseTarget('#/settings'), null)
  assert.equal(parseTarget('abc'), null)
  assert.equal(parseTarget(''), null)
  assert.equal(parseTarget(null), null)
})

test('the route of an entry matches the backend and parses back', () => {
  const run = { id: 'cron:job-disk:run-7', kind: 'automation' as const, sessionId: null }
  assert.equal(targetUrl(run), '#/inbox/item/cron%3Ajob-disk%3Arun-7')
  assert.equal(parseTarget(targetUrl(run))?.itemId, run.id)
  assert.equal(targetUrl({ ...run, sessionId: 's1' }), '#/board/s1')
  assert.equal(targetUrl({ id: 'req:p1', kind: 'approval', sessionId: 's1' }), '#/inbox/s1')
  assert.equal(targetUrl({ id: 'done:s1:4', kind: 'done', sessionId: 's1' }), '#/board/s1')
  assert.equal(targetUrl({ id: 'perm:x', kind: 'permission', sessionId: null }), '#/inbox')
})

test('plugin routes: a plugin tab and one of its items', () => {
  assert.deepEqual(parseTarget('#/plugin:mails'), { tab: 'plugin:mails', sessionId: null, itemId: null, pluginItem: null })
  assert.deepEqual(parseTarget('#/plugin:mails/thread%2F42'), { tab: 'plugin:mails', sessionId: null, itemId: null, pluginItem: 'thread/42' })
  assert.deepEqual(parseTarget('#/plugin:tools.second/x'), { tab: 'plugin:tools.second', sessionId: null, itemId: null, pluginItem: 'x' })
  // Malformed plugin ids are no route.
  assert.equal(parseTarget('#/plugin:Bad!'), null)
  assert.equal(parseTarget('#/plugin:'), null)
  // An inbox entry of a plugin that names an item opens that item; without one it is an inbox entry.
  assert.equal(targetUrl({ id: 'plugin:mails:1', kind: 'automation', sessionId: null, source: 'plugin', plugin: 'mails', pluginItem: 't/1' }), '#/plugin:mails/t%2F1')
  assert.equal(targetUrl({ id: 'plugin:mails:1', kind: 'automation', sessionId: null, source: 'plugin', plugin: 'mails' }), '#/inbox/item/plugin%3Amails%3A1')
})

test('Chat-tab chats (ADR 0022) open in the Chat tab, not on the board', () => {
  assert.deepEqual(parseTarget('#/chat/20261204_090000_cd34'), { tab: 'chat', sessionId: '20261204_090000_cd34', itemId: null })
  assert.deepEqual(parseTarget('#/chat'), { tab: 'chat', sessionId: null, itemId: null })
  const done = { id: 'done:q1:7', kind: 'done' as const, sessionId: 'q1', quick: true }
  assert.equal(targetUrl(done), '#/chat/q1')
  assert.deepEqual(parseTarget(targetUrl(done)), { tab: 'chat', sessionId: 'q1', itemId: null })
  // A question of a Chat-tab chat still goes through the inbox; the app then opens the thread in the Chat tab.
  assert.equal(targetUrl({ id: 'req:p2', kind: 'clarify', sessionId: 'q1', quick: true }), '#/inbox/q1')
})
