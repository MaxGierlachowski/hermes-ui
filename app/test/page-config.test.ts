// node --test: the page config a backend injects and what the URL asks for when the web build opens.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePageConfig, parseStartLink } from '../src/lib/page-config.ts'

const ID = 'b'.repeat(64)

test('page config: present only when a backend served the page', () => {
  assert.equal(parsePageConfig(null), null)
  assert.equal(parsePageConfig('not json'), null)
  assert.deepEqual(parsePageConfig('{"base":"","auth":"token","pairingUrl":null}'), { base: '', auth: 'token', pairingUrl: null })
  assert.deepEqual(parsePageConfig('{"base":"/hermes/","auth":"proxy","pairingUrl":"/devices?pair=1"}'), { base: '/hermes', auth: 'proxy', pairingUrl: '/devices?pair=1' })
  assert.deepEqual(parsePageConfig('{"base":"//evil.example","auth":"x"}'), { base: '', auth: 'token', pairingUrl: null })
})

test('start link: pairing fragment, notification route, compose', () => {
  const pair = parseStartLink(`https://user.github.io/hermes-ui/app/#iroh=${ID}&relay=https%3A%2F%2Fr.example&pair=ABC&base=/hermes`)
  assert.equal(pair.pairLink, `#iroh=${ID}&relay=https%3A%2F%2Fr.example&pair=ABC&base=/hermes`)
  assert.equal(pair.route, null)
  assert.equal(pair.clean, '/hermes-ui/app/')

  const route = parseStartLink('http://127.0.0.1:8787/hermes/#/inbox/item/abc')
  assert.deepEqual(route, { pairLink: null, route: '#/inbox/item/abc', compose: null, clean: '/hermes/' })

  const compose = parseStartLink('http://127.0.0.1:8787/?compose=Summarise%20this&x=1')
  assert.equal(compose.compose, 'Summarise this')
  assert.equal(compose.clean, '/?x=1')

  const plain = parseStartLink('http://127.0.0.1:8787/thread/abc')
  assert.deepEqual(plain, { pairLink: null, route: null, compose: null, clean: '/thread/abc' })
  assert.equal(parseStartLink('http://h/?compose=%20%20').compose, null)
})
