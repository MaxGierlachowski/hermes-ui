// End to end over HTTP: a Done card stays Done when only events arrive (Paseo updates, cron notices),
// Hermes' posts in the Chat tab (opt-in, dedupe by fingerprint, the notify token) and the settings API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from './helpers/server.mjs';

const TOKEN = 'test-board-token-0123456789';
const NOTIFY = 'test-notify-token-0123456789';
const UPDATE = '[Paseo agent update] Automatic notice from the hermes-paseo-bridge plugin, not typed by the user.\n- Agent "Deploy" (0b5c9f2e-1111-2222-3333-444455556666) finished its turn.';
const CRON = '[IMPORTANT: You are running as a scheduled cron job. …]\nCheck Sentry.';

let srv;
before(async () => {
  srv = await startServer({ HERMES_UI_TOKEN: TOKEN, HERMES_UI_NOTIFY_TOKEN: NOTIFY }, {
    sessions: [
      { id: 'chat-1', messages: [{ role: 'user', content: 'Ship the release' }, { role: 'assistant', content: 'Shipped.' }] },
      { id: 'run-1', source: 'cron', messages: [{ role: 'user', content: CRON }, { role: 'assistant', content: 'Login crashes on iOS (TypeError).' }] },
      { id: 'run-2', source: 'cron', messages: [{ role: 'user', content: CRON }, { role: 'assistant', content: 'Login still crashes, 12 more.' }] },
    ],
  });
});
after(async () => { await srv?.stop(); });

const call = (p, { method = 'GET', json, token = TOKEN } = {}) => fetch(srv.base + p, {
  method, headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : undefined,
}).then(async (r) => ({ status: r.status, body: await r.json() }));
const add = (id, role, content) => {
  const db = new DatabaseSync(path.join(srv.home, 'hermes', 'state.db'));
  db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)').run(id, role, content, Date.now() / 1000);
  db.close();
};
const column = async (id) => (await call(`/api/sessions/${id}`)).body.session?.column;

test('a Done card stays Done when an agent update and its turn arrive; a typed message reopens it', async () => {
  assert.equal((await call('/api/sessions/chat-1/column', { method: 'POST', json: { column: 'done' } })).status, 200);
  add('chat-1', 'user', UPDATE);
  add('chat-1', 'assistant', 'The deploy agent finished again, nothing new.');
  assert.equal(await column('chat-1'), 'done');
  add('chat-1', 'user', 'Wait, roll it back please');
  assert.equal(await column('chat-1'), 'waiting');
});

test('posts in the Chat tab: off until opted in, then a post, then a repeat for the same fingerprint', async () => {
  const offer = (sessionId, token = NOTIFY) => call('/api/quick/promote', { method: 'POST', token, json: { sessionId, source: 'cron:sentry', urgency: 'critical', fingerprint: 'TypeError@login', headline: 'Login crashes on iOS' } });
  assert.deepEqual((await offer('run-1')).body, { posted: false, reason: 'not-opted-in' });
  assert.equal((await offer('run-1', 'wrong')).status, 401);
  // The notify token may post, but not change settings.
  assert.equal((await call('/api/settings', { method: 'PUT', token: NOTIFY, json: {} })).status, 401);
  const put = await call('/api/settings', { method: 'PUT', json: { proactive: { quietHours: null, sources: { 'cron:sentry': 'all' } } } });
  assert.deepEqual(put.body.settings.proactive.sources, { 'cron:sentry': 'all' });
  assert.deepEqual((await offer('run-1')).body, { posted: true, threadId: 'run-1', push: true });
  assert.deepEqual((await offer('run-1')).body, { posted: false, reason: 'already-posted' });
  assert.deepEqual((await offer('run-2')).body, { posted: false, repeat: true, threadId: 'run-1', count: 2 });

  const feed = (await call('/api/quick')).body.items;
  assert.equal(feed.length, 1);
  const post = feed[0];
  assert.equal(post.id, 'run-1');
  assert.deepEqual(post.message.text, 'Login crashes on iOS');
  assert.equal(post.message.author, 'hermes');
  assert.equal(post.post.urgency, 'critical');
  assert.equal(post.post.repeats.count, 2);
  assert.equal(post.replies, 1); // the run's analysis
  const view = (await call('/api/settings')).body;
  assert.equal(view.proactive.postsToday, 1);
  // Not a board card any more, not even behind the Cron/system filter.
  const board = (await call('/api/sessions?limit=50&system=1')).body.sessions.map((c) => c.id);
  assert.ok(!board.includes('run-1'));
});

test('settings: default models per kind and the cleanup service', async () => {
  const r = await call('/api/settings', { method: 'PUT', json: { models: { chat: { model: 'm1', provider: 'p1' } }, cleanup: { enabled: true, idleHours: 48 } } });
  assert.deepEqual(r.body.settings.models, { chat: { model: 'm1', provider: 'p1' }, automation: null, cleanup: null });
  assert.equal(r.body.settings.cleanup.idleHours, 48);
  assert.equal(r.body.cleanup.enabled, true);
  // Kept across a read.
  assert.deepEqual((await call('/api/settings')).body.settings.models.chat, { model: 'm1', provider: 'p1' });
});
