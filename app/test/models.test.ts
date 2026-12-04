// node --test (Node strips the types): the rows of the "new chat" model picker and the value it sends.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_MODEL, decodeChoice, encodeChoice, pickerRows, usableOptions } from '../src/lib/models.ts'

const OPTIONS = {
  current: { model: 'claude-opus-5-5', provider: 'anthropic' },
  providers: [
    { slug: 'anthropic', name: 'Anthropic', models: ['claude-opus-5-5', 'claude-sonnet-5-5'] },
    { slug: 'openrouter', name: 'OpenRouter', models: ['google/gemini-2.5-pro', 'openai/gpt-5', 'x/y'], limited: { 'openai/gpt-5': '2026-12-04T13:00:00Z', 'x/y': null } },
  ],
}

test('default first, then the models grouped by provider; limited ones marked with their time', () => {
  assert.deepEqual(pickerRows(OPTIONS), [
    { kind: 'default', value: DEFAULT_MODEL, current: 'claude-opus-5-5' },
    { kind: 'provider', name: 'Anthropic' },
    { kind: 'model', value: '["anthropic","claude-opus-5-5"]', model: 'claude-opus-5-5', provider: 'anthropic', limited: false, until: null },
    { kind: 'model', value: '["anthropic","claude-sonnet-5-5"]', model: 'claude-sonnet-5-5', provider: 'anthropic', limited: false, until: null },
    { kind: 'provider', name: 'OpenRouter' },
    { kind: 'model', value: '["openrouter","google/gemini-2.5-pro"]', model: 'google/gemini-2.5-pro', provider: 'openrouter', limited: false, until: null },
    { kind: 'model', value: '["openrouter","openai/gpt-5"]', model: 'openai/gpt-5', provider: 'openrouter', limited: true, until: '2026-12-04T13:00:00Z' },
    { kind: 'model', value: '["openrouter","x/y"]', model: 'x/y', provider: 'openrouter', limited: true, until: null },
  ])
})

test('one provider: no heading; no current model: a plain default', () => {
  const rows = pickerRows({ current: null, providers: [OPTIONS.providers[0]] })
  assert.deepEqual(rows.map((r) => r.kind), ['default', 'model', 'model'])
  assert.deepEqual(rows[0], { kind: 'default', value: DEFAULT_MODEL, current: null })
})

test('the value round-trips to the pair; the default and junk send nothing', () => {
  const pair = { provider: 'openrouter', model: 'google/gemini-2.5-pro' }
  assert.deepEqual(decodeChoice(encodeChoice(pair)), pair)
  assert.equal(decodeChoice(DEFAULT_MODEL), undefined)
  assert.equal(decodeChoice('not json'), undefined)
  assert.equal(decodeChoice('["anthropic"]'), undefined)
  assert.equal(decodeChoice('[1,2]'), undefined)
})

test('a picker only for a list with providers', () => {
  assert.equal(usableOptions(null), null)
  assert.equal(usableOptions({ current: null, providers: [] }), null)
  assert.equal(usableOptions(OPTIONS), OPTIONS)
})
