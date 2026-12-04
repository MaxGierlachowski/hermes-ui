import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cachedModelOptions, modelChoice, pickerOptions } from '../src/models.mjs';
import { HermesGateway } from '../src/hermes-ws.mjs';
import { startServer } from './helpers/server.mjs';

test('picker options keep usable providers with their available models', () => {
  const options = pickerOptions({
    model: 'claude-opus-5-5',
    provider: 'anthropic',
    providers: [
      { slug: 'anthropic', name: 'Anthropic', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-old', 'claude-opus-5-5'], unavailable_models: ['claude-old'], authenticated: true },
      { slug: 'openrouter', name: '', models: ['google/gemini-2.5-pro'] },
      { slug: 'nous', name: 'Nous Portal', models: ['hermes-4'], authenticated: false },
      { slug: 'empty', name: 'Empty', models: [] },
      { name: 'No slug', models: ['x'] },
    ],
  });
  assert.deepEqual(options, {
    current: { model: 'claude-opus-5-5', provider: 'anthropic' },
    providers: [
      { slug: 'anthropic', name: 'Anthropic', models: ['claude-opus-5-5', 'claude-sonnet-5-5'] },
      { slug: 'openrouter', name: 'openrouter', models: ['google/gemini-2.5-pro'] },
    ],
  });
});

test('rate-limited models are marked, with the time they free up while it lies ahead', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const options = pickerOptions({
    providers: [
      { slug: 'a', name: 'A', models: ['m1', 'm2', 'm3'], authenticated: true, limit: { scope: 'models', models: { m1: '2026-12-04T13:00:00Z', m2: '2026-12-04T11:00:00Z', gone: '2026-12-04T13:00:00Z' } } },
      { slug: 'b', name: 'B', models: ['x', 'y'], authenticated: true, limit: { scope: 'account', resets_at: '2026-12-04T12:30:00Z' } },
      { slug: 'c', name: 'C', models: ['z'], authenticated: true, limit: { scope: 'account' } },
      { slug: 'd', name: 'D', models: ['w'], authenticated: true, limit: { scope: 'account', resets_at: '2026-12-04T11:59:00Z' } },
    ],
  }, now);
  assert.deepEqual(options.providers.map((p) => p.limited), [
    { m1: '2026-12-04T13:00:00Z' },
    { x: '2026-12-04T12:30:00Z', y: '2026-12-04T12:30:00Z' },
    { z: null },
    undefined,
  ]);
});

test('picker options tolerate an empty or malformed gateway answer', () => {
  assert.deepEqual(pickerOptions(undefined), { current: null, providers: [] });
  assert.deepEqual(pickerOptions({ providers: 'nope', model: '' }), { current: null, providers: [] });
});

test('a model choice needs both model and provider', () => {
  assert.deepEqual(modelChoice({ model: ' claude-sonnet-5-5 ', provider: 'anthropic' }), { model: 'claude-sonnet-5-5', provider: 'anthropic' });
  assert.deepEqual(modelChoice({ model: 'claude-sonnet-5-5' }), {});
  assert.deepEqual(modelChoice({ provider: 'anthropic' }), {});
  assert.deepEqual(modelChoice({ model: 1, provider: {} }), {});
  assert.deepEqual(modelChoice(undefined), {});
});

const recordingGateway = () => {
  const gateway = new HermesGateway({ hermesHome: '/nonexistent' });
  gateway.calls = [];
  gateway.call = async (method, params, timeoutMs) => { gateway.calls.push({ method, params, timeoutMs }); return { session_id: 'sid' }; };
  return gateway;
};

test('session.create carries model + provider only when both are chosen', async () => {
  const gateway = recordingGateway();
  await gateway.createSession({ title: 'T' });
  await gateway.createSession({ title: 'T', model: 'claude-sonnet-5-5', provider: 'anthropic' });
  await gateway.createSession({ title: 'T', model: 'claude-sonnet-5-5' });
  const [plain, picked, partial] = gateway.calls.map((c) => c.params);
  assert.equal('model' in plain || 'provider' in plain, false, 'default chat sends neither field');
  assert.equal(picked.model, 'claude-sonnet-5-5');
  assert.equal(picked.provider, 'anthropic');
  assert.equal('model' in partial || 'provider' in partial, false);
});

test('a model/provider pair the gateway rejects (invalid params) becomes a 400 with its message', async () => {
  const gateway = new HermesGateway({ hermesHome: '/nonexistent' });
  gateway.call = async () => { throw Object.assign(new Error('model gpt-x is not served by provider anthropic'), { code: -32602 }); };
  await assert.rejects(gateway.createSession({ model: 'gpt-x', provider: 'anthropic' }), (err) => err.status === 400 && /not served/.test(err.message));
  gateway.call = async () => { throw new Error('gateway connection closed'); };
  await assert.rejects(gateway.createSession({}), (err) => err.status === undefined);
});

test('GET /api/models answers 503 while the gateway is offline', async () => {
  const srv = await startServer({ HERMES_UI_TOKEN: 'test-board-token-0123456789' });
  try {
    const res = await fetch(`${srv.base}/api/models`, { headers: { Authorization: 'Bearer test-board-token-0123456789' } });
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /not connected/);
  } finally { await srv.stop(); }
});

test('model options are read from the gateway with a long timeout', async () => {
  const gateway = recordingGateway();
  await gateway.modelOptions();
  assert.deepEqual(gateway.calls, [{ method: 'model.options', params: {}, timeoutMs: 60000 }]);
});

test('model options send no profile_id (the ticketed socket is bound to the profile; the gateway rejects unknown params)', async () => {
  const gateway = recordingGateway();
  gateway.profileId = '/home/u/.hermes/profiles/work';
  await gateway.modelOptions();
  assert.deepEqual(gateway.calls, [{ method: 'model.options', params: {}, timeoutMs: 60000 }]);
});

test('one model.options answer serves every picker for 45 s, concurrent calls share it', async () => {
  let clock = 0;
  let calls = 0;
  let fail = false;
  const cached = cachedModelOptions(async () => { calls += 1; await new Promise((r) => setTimeout(r, 5)); if (fail) throw new Error('boom'); return { n: calls }; }, { now: () => clock });
  const [a, b] = await Promise.all([cached(), cached()]);
  assert.equal(calls, 1);
  assert.equal(a, b);
  clock = 44_999;
  assert.deepEqual(await cached(), { n: 1 });
  assert.equal(calls, 1);
  clock = 45_000;
  assert.deepEqual(await cached(), { n: 2 });
  fail = true;
  clock = 100_000;
  await assert.rejects(cached(), /boom/);
  fail = false;
  assert.deepEqual(await cached(), { n: 4 }, 'a failed call is not cached');
});

test('a draft keeps its model + provider pair and its card shows the model', async () => {
  const srv = await startServer({ HERMES_UI_TOKEN: 'test-board-token-0123456789' });
  const auth = { Authorization: 'Bearer test-board-token-0123456789' };
  const post = (json) => fetch(`${srv.base}/api/sessions`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(json) }).then((r) => r.json());
  try {
    const { session } = await post({ draft: true, text: 'later', model: 'claude-sonnet-5-5', provider: 'anthropic', images: [], audio: null });
    assert.equal(session.draft, true);
    assert.equal(session.model, 'claude-sonnet-5-5');
    const partial = await post({ draft: true, text: 'later', model: 'claude-sonnet-5-5', images: [], audio: null });
    assert.equal('model' in partial.session, false, 'a model without its provider is not kept');
    const list = await fetch(`${srv.base}/api/sessions`, { headers: auth }).then((r) => r.json());
    assert.deepEqual(list.sessions.filter((s) => s.draft).map((s) => s.model ?? null).sort(), ['claude-sonnet-5-5', null]);
  } finally { await srv.stop(); }
});
