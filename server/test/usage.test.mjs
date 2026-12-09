import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Usage, oauthWindows, paseoAccounts } from '../src/usage.mjs';

const home = (pool) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ credential_pool: pool }));
  return dir;
};

test('usage: Anthropic windows and the Paseo pool map to one shape', () => {
  assert.deepEqual(oauthWindows({ five_hour: { utilization: 42.25, resets_at: '2026-12-09T15:00:00Z' }, seven_day: { utilization: 7, resets_at: null }, extra_usage: {} }), [
    { id: 'five_hour', kind: 'session', usedPct: 42.3, resetsAt: '2026-12-09T15:00:00Z' },
    { id: 'seven_day', kind: 'week', usedPct: 7, resetsAt: null },
  ]);
  const [a, b] = paseoAccounts({ accounts: [
    { id: 'bot-01', label: 'Bot 01', active: true, usage: { status: 'available', windows: [{ id: 'five_hour', label: '5h', usedPct: 100, resetsAt: 'x' }] } },
    { id: 'bot-02', usage: { status: 'error', windows: [] } },
  ] });
  assert.deepEqual(a, { key: 'paseo:bot-01', source: 'paseo', label: 'Bot 01', active: true, windows: [{ id: 'five_hour', kind: 'session', label: '5h', usedPct: 100, resetsAt: 'x' }] });
  assert.equal(b.error, 'error');
});

test('usage: Hermes OAuth credentials are asked once each, the token never comes back', async () => {
  const token = 'sk-ant-oat01-secret';
  const shared = { id: 'c1', label: 'max@claude', auth_type: 'oauth', access_token: token };
  const homes = [
    { profile: 'default', home: home({ anthropic: [shared, { id: 'k', auth_type: 'api_key', access_token: 'sk-ant-api' }] }) },
    { profile: 'work', home: home({ anthropic: [shared, { id: 'c2', label: 'old', access_token: 'sk-ant-oat01-old', expires_at_ms: 1 }] }) },
  ];
  const calls = [];
  const fetch = async (url, { headers }) => {
    calls.push([url, headers.Authorization]);
    return { ok: true, json: async () => ({ five_hour: { utilization: 10, resets_at: 'r' }, seven_day: { utilization: 55, resets_at: 'w' } }) };
  };
  const accounts = { enabled: true, usage: async () => ({ accounts: [{ id: 'bot-01', usage: { status: 'available', windows: [] } }] }) };
  const usage = new Usage({ accounts, homes: () => homes, fetch });
  const r = await usage.report();
  assert.equal(r.paseo, true);
  assert.deepEqual(r.accounts.map((a) => [a.key, a.error || null, a.windows.map((w) => w.usedPct)]), [
    ['paseo:bot-01', null, []],
    ['hermes:default:c1', null, [10, 55]],
    ['hermes:work:c2', 'expired', []],
  ]);
  assert.deepEqual(calls, [['https://api.anthropic.com/api/oauth/usage', `Bearer ${token}`]]);
  assert.ok(!JSON.stringify(r).includes('sk-ant'));
  await usage.report(); // cached
  assert.equal(calls.length, 1);
  await usage.report({ fresh: true });
  assert.equal(calls.length, 2);
});

test('usage: a rejected token or no answer shows as an error on that account', async () => {
  const homes = [{ profile: 'default', home: home({ anthropic: [{ id: 'c1', access_token: 'sk-ant-oat01-x' }] }) }];
  const r401 = await new Usage({ homes: () => homes, fetch: async () => ({ ok: false, status: 401 }) }).report();
  assert.deepEqual([r401.paseo, r401.accounts[0].error], [false, 'expired']);
  const down = await new Usage({ homes: () => homes, fetch: async () => { throw new Error('offline'); } }).report();
  assert.equal(down.accounts[0].error, 'unreachable');
});
