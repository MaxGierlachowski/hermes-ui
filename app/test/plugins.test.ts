// node --test (Node strips the types): plugin tab ids, shared by the backend, the app and its routes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePluginTab, pluginTabId, PLUGIN_ID_RE, scopeNames, whenHolds } from '../../shared/plugins.ts'

test('tab ids of plugin tabs', () => {
  assert.equal(pluginTabId('mails', 'mails'), 'plugin:mails')
  assert.equal(pluginTabId('tools', 'second'), 'plugin:tools.second')
  assert.deepEqual(parsePluginTab('plugin:mails'), { plugin: 'mails', tab: 'mails' })
  assert.deepEqual(parsePluginTab('plugin:tools.second'), { plugin: 'tools', tab: 'second' })
  for (const bad of ['board', 'inbox', 'plugin:', 'plugin:Mails', 'plugin:a/b', 'plugin:a.b.c', '', null, undefined]) assert.equal(parsePluginTab(bad), null, String(bad))
  assert.ok(PLUGIN_ID_RE.test('my-plugin'))
  assert.ok(!PLUGIN_ID_RE.test('1abc'))
})

test('settings shown only when other settings have a value (when); scope names', () => {
  assert.equal(whenHolds(undefined, {}), true)
  assert.equal(whenHolds({ provider: 'google' }, { provider: 'google' }), true)
  assert.equal(whenHolds({ provider: 'google' }, { provider: 'imap' }), false)
  assert.equal(whenHolds({ provider: ['a', 'b'] }, { provider: 'b' }), true)
  assert.equal(whenHolds({ provider: 'google', allowSend: true }, { provider: 'google', allowSend: false }), false)
  assert.equal(scopeNames(['https://www.googleapis.com/auth/gmail.modify', 'openid', 'https://api.example.com/read']), 'gmail.modify, openid, read')
})
