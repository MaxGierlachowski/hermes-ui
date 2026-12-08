import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Cleanup, buildPrompt, parseDecisions } from '../src/cleanup.mjs';
import { normalize } from '../src/settings.mjs';

const items = [
  { id: 'a', kind: 'idle', title: 'Old task' },
  { id: 'b', kind: 'done-activity', title: 'Merged PR' },
  { id: 'c', kind: 'hidden', title: 'Agent update' },
];

test('decisions: only known ids and actions allowed for their kind, first answer per id wins', () => {
  const reply = 'Here you go:\n```json\n[{"id":"a","action":"done","reason":"finished"},{"id":"b","action":"done"},{"id":"c","action":"card"},{"id":"x","action":"done"},{"id":"a","action":"keep"}]\n```';
  assert.deepEqual(parseDecisions(reply, items), [
    { id: 'a', kind: 'idle', action: 'done', reason: 'finished' },
    { id: 'c', kind: 'hidden', action: 'card', reason: '' },
  ]);
  assert.deepEqual(parseDecisions('[{"id":"b","action":"waiting"}]', items), [{ id: 'b', kind: 'done-activity', action: 'waiting', reason: '' }]);
  assert.deepEqual(parseDecisions('no json here', items), []);
  assert.match(buildPrompt(items), /"id": "a"/);
});

function service(collect, reply) {
  const settings = normalize({ cleanup: { enabled: true }, models: { automation: { model: 'm', provider: 'p' } } });
  const calls = { start: [], ask: 0, applied: [] };
  const c = new Cleanup(fs.mkdtempSync(path.join(os.tmpdir(), 'hk-clean-')), {
    settings: () => settings,
    collect,
    start: async (o) => { calls.start.push(o); return `run${calls.start.length}`; },
    ask: async () => { calls.ask++; return reply; },
    apply: (d) => { calls.applied.push(d); return true; },
    log: () => {},
  });
  return { c, calls };
}

test('a quiet board costs no model call; an item is asked about again only once it changed', async () => {
  let sig = '1';
  const { c, calls } = service(() => [{ item: items[0], sig }], '[{"id":"a","action":"keep"}]');
  await c.run();
  assert.equal(calls.ask, 1);
  assert.deepEqual(calls.start[0], { title: 'Hermes UI cleanup', model: 'm', provider: 'p' }); // falls back to the automation model
  assert.equal(c.isOwn('run1'), true);
  await c.run();
  assert.equal(calls.ask, 1);
  sig = '2';
  await c.run();
  assert.equal(calls.ask, 2);
  assert.deepEqual(calls.applied, []); // keep changes nothing
});

test('applied decisions are logged with title and reason', async () => {
  const { c, calls } = service(() => items.map((item) => ({ item, sig: '1' })), '[{"id":"a","action":"done","reason":"shipped"},{"id":"c","action":"card","reason":"needs review"}]');
  const r = await c.run();
  assert.deepEqual(r, { checked: 3, answered: 2, changed: 2 });
  assert.deepEqual(calls.applied.map((d) => d.action), ['done', 'card']);
  assert.deepEqual(c.status().log.map((l) => [l.title, l.action, l.reason]), [['Agent update', 'card', 'needs review'], ['Old task', 'done', 'shipped']]);
  // "b" got no answer: it comes back next time.
  assert.deepEqual(c.pending().map((x) => x.item.id), ['b']);
});
