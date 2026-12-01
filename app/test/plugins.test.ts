// node --test (Node strips the types): plugin tab ids, shared by the backend, the app and its routes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePluginTab, pluginTabId, PLUGIN_ID_RE } from '../../shared/plugins.ts'

test('tab ids of plugin tabs', () => {
  assert.equal(pluginTabId('mails', 'mails'), 'plugin:mails')
  assert.equal(pluginTabId('tools', 'second'), 'plugin:tools.second')
  assert.deepEqual(parsePluginTab('plugin:mails'), { plugin: 'mails', tab: 'mails' })
  assert.deepEqual(parsePluginTab('plugin:tools.second'), { plugin: 'tools', tab: 'second' })
  for (const bad of ['board', 'inbox', 'plugin:', 'plugin:Mails', 'plugin:a/b', 'plugin:a.b.c', '', null, undefined]) assert.equal(parsePluginTab(bad), null, String(bad))
  assert.ok(PLUGIN_ID_RE.test('hermes-ui-mail'.slice(0, 40)))
  assert.ok(!PLUGIN_ID_RE.test('1abc'))
})
