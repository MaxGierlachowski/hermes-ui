// node --test (Node strips the types): pairing links with base= (agentbox: base=/hermes) and the
// connection wrapper that sends every request below that base.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanBasePath, parsePairingLink } from '../../shared/pairing.ts'
import { withBase } from '../src/lib/base-path.ts'

const ID = 'a'.repeat(64)

test('pairing links: base is optional and cleaned', () => {
  assert.deepEqual(parsePairingLink(`https://ui.example/app/#iroh=${ID}&pair=ABCD2345&base=/hermes`), { endpointId: ID, relayUrl: undefined, code: 'ABCD2345', base: '/hermes' })
  assert.deepEqual(parsePairingLink(`hermesui://pair?iroh=${ID}&relay=https%3A%2F%2Frelay.example&pair=X&base=%2Fhermes%2F`), { endpointId: ID, relayUrl: 'https://relay.example', code: 'X', base: '/hermes' })
  // Standalone links (hermes-ui pair) stay exactly as before: no base key at all.
  assert.deepEqual(parsePairingLink(`#iroh=${ID}&pair=X`), { endpointId: ID, relayUrl: undefined, code: 'X' })
  for (const bad of ['../etc', '//evil.example', '/a b', 'https://evil.example', '/a/../b']) {
    assert.equal(parsePairingLink(`#iroh=${ID}&base=${encodeURIComponent(bad)}`)?.base, undefined, bad)
  }
  assert.equal(cleanBasePath('/apps/hermes-ui/'), '/apps/hermes-ui')
  assert.equal(parsePairingLink('#iroh=nothex&base=/hermes'), null)
})

function recorder() {
  const calls: string[] = []
  const res = { status: 200, ok: true, text: async () => '{}', cancel() {} }
  return {
    calls,
    backend: {
      gateway: { endpointId: ID },
      endpointId: 'device',
      fetch: async (p: string) => { calls.push(`fetch ${p}`); return res },
      events: (p: string) => { calls.push(`events ${p}`); return () => {} },
      download: async (p: string) => { calls.push(`download ${p}`); return { status: 200 } },
      mediaUrl: (p: string) => { calls.push(`media ${p}`); return `blob:${p}` },
      connectionInfo: () => null,
      relayProblem: () => null,
    },
  }
}

test('withBase sends every request below the base', async () => {
  const { calls, backend } = recorder()
  const b = withBase(backend, '/hermes')
  await b.fetch('/api/pair/redeem', { method: 'POST', json: { code: 'X' } })
  await b.fetch('/api/sessions?limit=50')
  b.events('/api/events', () => {})
  await b.download!('/api/media/a/b.png', 'file:///tmp/x')
  assert.equal(await b.mediaUrl!('/api/file?path=%2Fx.png'), 'blob:/hermes/api/file?path=%2Fx.png')
  // Never twice.
  await b.fetch('/hermes/api/health')
  assert.deepEqual(calls, ['fetch /hermes/api/pair/redeem', 'fetch /hermes/api/sessions?limit=50', 'events /hermes/api/events', 'download /hermes/api/media/a/b.png', 'media /hermes/api/file?path=%2Fx.png', 'fetch /hermes/api/health'])
  assert.equal(b.gateway.endpointId, ID)
  assert.equal(b.endpointId, 'device')
})

test('without a base the backend is used as it is', () => {
  const { backend } = recorder()
  assert.equal(withBase(backend, undefined), backend)
  assert.equal(withBase(backend, ''), backend)
  assert.equal(withBase(backend, cleanBasePath('../x')), backend)
})
