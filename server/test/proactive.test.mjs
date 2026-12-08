import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULTS, inQuietHours, normalize } from '../src/settings.mjs';
import { Proactive, parseChatMarker, stripChatMarker } from '../src/proactive.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hk-pro-'));
// 2026-12-08 12:00 local time: outside the default quiet hours.
const NOON = new Date(2026, 11, 8, 12, 0).getTime();

function setup(proactive = {}, start = NOON) {
  let now = start;
  const settings = { proactive: normalize({ proactive: { sources: { 'cron:sentry': 'all', 'cron:ops': 'critical' }, ...proactive } }).proactive };
  const p = new Proactive(tmp(), { settings, now: () => now });
  const post = (o) => {
    const d = p.decide(o, { isPosted: () => true });
    if (d.action !== 'refuse') p.record({ ...o, ...d, sessionId: o.sessionId || `s${now}` });
    return d;
  };
  return { p, post, tick: (min) => { now += min * 60e3; } };
}

test('settings: defaults, bad values fall back, models need both fields, off sources are dropped', () => {
  assert.deepEqual(normalize({}), DEFAULTS);
  const s = normalize({ models: { chat: { model: 'm', provider: 'p' }, cleanup: { model: 'x' } }, proactive: { budgetPerDay: 'lots', quietHours: { from: '25:00', to: '07:00' }, sources: { 'cron:a': 'all', 'cron:b': 'off', 'cron:c': 'loud' } }, cleanup: { intervalMinutes: 1 } });
  assert.deepEqual(s.models, { chat: { model: 'm', provider: 'p' }, automation: null, cleanup: null });
  assert.equal(s.proactive.budgetPerDay, 5);
  assert.equal(s.proactive.quietHours, null);
  assert.deepEqual(s.proactive.sources, { 'cron:a': 'all' });
  assert.equal(s.cleanup.intervalMinutes, 15);
  // A partial change keeps the rest.
  assert.deepEqual(normalize({ cleanup: { enabled: true } }, s).models, s.models);
});

test('quiet hours across midnight', () => {
  const q = { from: '22:00', to: '07:00' };
  assert.equal(inQuietHours(q, new Date(2026, 0, 1, 23, 30)), true);
  assert.equal(inQuietHours(q, new Date(2026, 0, 1, 6, 59)), true);
  assert.equal(inQuietHours(q, new Date(2026, 0, 1, 7, 0)), false);
  assert.equal(inQuietHours({ from: '12:00', to: '13:00' }, new Date(2026, 0, 1, 12, 30)), true);
  assert.equal(inQuietHours(null), false);
});

test('opt-in: unknown automations never post, "critical" takes no suggestions', () => {
  const { post } = setup();
  assert.deepEqual(post({ source: 'cron:other', urgency: 'critical' }), { action: 'refuse', reason: 'not-opted-in' });
  assert.deepEqual(post({ source: 'cron:ops', urgency: 'suggestion' }), { action: 'refuse', reason: 'suggestions-off' });
  assert.equal(post({ source: 'cron:ops', urgency: 'critical' }).action, 'post');
});

test('budget per day and pause per automation', () => {
  const { post, tick } = setup({ budgetPerDay: 2, pauseMinutes: 30, sources: { 'cron:a': 'all', 'cron:b': 'all', 'cron:c': 'all' } });
  assert.equal(post({ source: 'cron:a', urgency: 'suggestion' }).action, 'post');
  assert.deepEqual(post({ source: 'cron:a', urgency: 'suggestion' }), { action: 'refuse', reason: 'pause' });
  assert.equal(post({ source: 'cron:b', urgency: 'suggestion' }).action, 'post');
  tick(60);
  assert.deepEqual(post({ source: 'cron:c', urgency: 'critical' }), { action: 'refuse', reason: 'budget' });
  tick(24 * 60); // next day
  assert.equal(post({ source: 'cron:c', urgency: 'critical' }).action, 'post');
});

test('the same fingerprint is a repeat on the first post, outside the budget; after dedupeDays a new post', () => {
  const { post, tick, p } = setup({ budgetPerDay: 1, pauseMinutes: 0, dedupeDays: 7 });
  const first = { source: 'cron:sentry', urgency: 'critical', fingerprint: 'TypeError@login', sessionId: 'run1', headline: 'Login crashes' };
  assert.equal(post(first).action, 'post');
  tick(10);
  assert.deepEqual(post({ ...first, sessionId: 'run2' }), { action: 'repeat', threadId: 'run1', count: 2 });
  assert.equal(p.data.fingerprints['TypeError@login'].count, 2);
  tick(8 * 24 * 60);
  assert.equal(post({ ...first, sessionId: 'run3' }).action, 'post');
});

test('quiet hours mute the push, not the post; critical pushes unless quietCritical', () => {
  const night = new Date(2026, 11, 8, 23, 0).getTime();
  assert.deepEqual(setup({}, night).post({ source: 'cron:sentry', urgency: 'suggestion' }), { action: 'post', push: false });
  assert.deepEqual(setup({}, night).post({ source: 'cron:sentry', urgency: 'critical' }), { action: 'post', push: true });
  assert.deepEqual(setup({ quietCritical: true }, night).post({ source: 'cron:sentry', urgency: 'critical' }), { action: 'post', push: false });
});

test('chat marker in a run\'s reply', () => {
  assert.deepEqual(parseChatMarker('[chat:critical fp=sentry-42] Login crashes on iOS\n\nDetails …'), { urgency: 'critical', fingerprint: 'sentry-42', headline: 'Login crashes on iOS' });
  assert.deepEqual(parseChatMarker('\n[CHAT:suggestion] PR #12 is green'), { urgency: 'suggestion', fingerprint: null, headline: 'PR #12 is green' });
  assert.equal(parseChatMarker('Nothing special [chat:critical] x'), null);
  assert.equal(stripChatMarker('[chat:critical] Head\nBody'), 'Body');
  assert.equal(stripChatMarker('Body'), 'Body');
});
