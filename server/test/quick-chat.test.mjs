// The Chat tab (ADR 0022): its sessions never become board cards, board chats never show in its feed.
// Unit tests of src/quick-chat.mjs, then the real server with a fake state.db and a marked session.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { QuickChats, parseFeedCursor, profileOf, threadSummary } from '../src/quick-chat.mjs';
import { startServer } from './helpers/server.mjs';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hk-quick-'));

test('QuickChats: marks persist; the feed pages newest first with a keyset cursor', () => {
  const dir = tmpDir();
  try {
    const q = new QuickChats(dir);
    q.add('a', { createdAt: 100, text: 'first' });
    q.add('b', { createdAt: 200 });
    q.add('c', { createdAt: 200 });
    q.add('d', { createdAt: 300 });
    assert.ok(new QuickChats(dir).has('a'), 'reloaded from data/quick-chat.json');
    assert.equal(new QuickChats(dir).get('a').text, 'first');
    const p1 = q.page({ limit: 2 });
    assert.deepEqual(p1.ids, ['d', 'c']);
    const p2 = q.page({ limit: 2, before: p1.nextCursor });
    assert.deepEqual(p2.ids, ['b', 'a']);
    assert.equal(p2.nextCursor, null);
    q.remove('d');
    assert.equal(q.has('d'), false);
    assert.equal(q.has(null), false);
    assert.equal(q.has('toString'), false, 'only own keys');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('parseFeedCursor: "<ts>:<id>", anything else is invalid', () => {
  assert.deepEqual(parseFeedCursor('12.5:abc:def'), { ts: 12.5, id: 'abc:def' });
  assert.equal(parseFeedCursor('x:1'), null);
  assert.equal(parseFeedCursor(':1'), null);
  assert.equal(parseFeedCursor(''), null);
});

test('threadSummary: the first user message is the message, later user/assistant messages are replies', () => {
  const s = threadSummary([
    { role: 'user', text: 'Wie spät ist es in Tokio?', ts: 10 },
    { role: 'tool', text: 'clock', ts: 11 },
    { role: 'assistant', text: '', ts: 12 },
    { role: 'assistant', text: '21:04', ts: 13 },
    { role: 'event', text: 'notice', ts: 14 },
    { role: 'user', text: 'Und in Sydney?', ts: 15 },
    { role: 'assistant', text: '23:04', ts: 16 },
  ]);
  assert.equal(s.message.text, 'Wie spät ist es in Tokio?');
  assert.equal(s.replies, 3);
  assert.equal(s.lastReplyAt, 16);
  assert.deepEqual(s.participants, ['hermes', 'user'], 'most recent first');
  assert.deepEqual(threadSummary([{ role: 'user', text: 'nur gefragt', ts: 1 }]), { message: { role: 'user', text: 'nur gefragt', ts: 1 }, replies: 0, lastReplyAt: null, participants: [] });
  assert.equal(threadSummary([]).message, null);
});

test('profileOf: the main home is "default", a profile home its name', () => {
  assert.equal(profileOf('/Users/x/.hermes'), 'default');
  assert.equal(profileOf('/Users/x/.hermes/profiles/work'), 'work');
});

// ---------- through the real server ----------
const TOKEN = 'test-token-quick';
const auth = { authorization: `Bearer ${TOKEN}` };
let srv;
const now = Date.now() / 1000;

test.before(async () => {
  srv = await startServer({ HERMES_UI_TOKEN: TOKEN }, {
    sessions: [
      { id: 'board-1', title: 'Release planen', messages: [{ role: 'user', content: 'Plane das Release' }, { role: 'assistant', content: 'Mache ich.' }] },
      { id: 'quick-1', title: 'Zeit in Tokio', messages: [
        { role: 'user', content: 'Wie spät ist es in Tokio?' },
        { role: 'assistant', content: 'Gerade 21:04.' },
        { role: 'user', content: 'Und in Sydney?' },
        { role: 'assistant', content: '23:04.' },
      ] },
      { id: 'quick-2', title: 'Regex', messages: [{ role: 'user', content: 'Regex für eine PLZ?' }, { role: 'assistant', content: '`^\\d{5}$`' }] },
    ],
    // quick-1 marked as a Chat-tab session; also pinned by an old column override, which must not make it a card.
    data: {
      'quick-chat.json': { sessions: { 'quick-1': { createdAt: now - 30, text: 'Wie spät ist es in Tokio?' }, 'quick-2': { createdAt: now - 10, text: '' } } },
      'board.json': { overrides: { 'quick-1': { column: 'waiting', msgId: 999, at: 0 } } },
    },
  });
});
test.after(async () => { await srv?.stop(); });

const get = (u) => fetch(`${srv.base}${u}`, { headers: auth });
const post = (u, json) => fetch(`${srv.base}${u}`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(json) });

test('board: a Chat-tab session is no card (not even when pinned), a board chat is', async () => {
  for (const q of ['', '?limit=50', '?limit=50&system=1']) {
    const r = await (await get(`/api/sessions${q}`)).json();
    const ids = r.sessions.map((s) => s.id);
    assert.ok(ids.includes('board-1'), `board chat on the board (${q})`);
    assert.ok(!ids.includes('quick-1') && !ids.includes('quick-2'), `no Chat-tab session on the board (${q})`);
  }
});

test('feed: only Chat-tab sessions, newest first, with message and thread line', async () => {
  const r = await (await get('/api/quick')).json();
  assert.deepEqual(r.items.map((x) => x.id), ['quick-2', 'quick-1']);
  assert.ok(!r.items.some((x) => x.id === 'board-1'), 'board chat not in the feed');
  assert.deepEqual(r.profile, { id: 'default', label: 'Default' });
  assert.equal(r.nextCursor, null);
  const tokio = r.items[1];
  assert.equal(tokio.quick, true);
  assert.equal(tokio.source, 'chat');
  assert.equal(tokio.message.text, 'Wie spät ist es in Tokio?');
  assert.equal(tokio.replies, 3);
  assert.deepEqual(tokio.participants, ['hermes', 'user']);
  assert.equal(typeof tokio.lastReplyAt, 'number');
  assert.equal(r.items[0].replies, 1);
});

test('feed pages with a cursor; a broken cursor is a 400', async () => {
  const p1 = await (await get('/api/quick?limit=1')).json();
  assert.deepEqual(p1.items.map((x) => x.id), ['quick-2']);
  assert.ok(p1.nextCursor);
  const p2 = await (await get(`/api/quick?limit=1&before=${encodeURIComponent(p1.nextCursor)}`)).json();
  assert.deepEqual(p2.items.map((x) => x.id), ['quick-1']);
  assert.equal(p2.nextCursor, null);
  assert.equal((await get('/api/quick?before=nope')).status, 400);
});

test('thread: the same endpoint as board chats, marked quick; no board column; empty messages refused', async () => {
  const t = await (await get('/api/sessions/quick-1')).json();
  assert.equal(t.session.quick, true);
  assert.deepEqual(t.messages.filter((m) => m.role !== 'tool').map((m) => m.text), ['Wie spät ist es in Tokio?', 'Gerade 21:04.', 'Und in Sydney?', '23:04.']);
  const b = await (await get('/api/sessions/board-1')).json();
  assert.equal(b.session.quick, undefined);
  assert.equal((await post('/api/sessions/quick-1/column', { column: 'done' })).status, 409);
  assert.equal((await post('/api/quick', { text: '  ' })).status, 400);
});

test('search finds Chat-tab sessions, marked quick so the app opens them in the Chat tab', async () => {
  const r = await (await get('/api/search?q=Tokio')).json();
  const hit = [...r.title, ...r.content].find((h) => h.session.id === 'quick-1');
  assert.ok(hit);
  assert.equal(hit.session.quick, true);
});

test('live: a change in a Chat-tab session reaches the feed (`quick`), never the board (`session`)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const ctrl = new AbortController();
  const res = await fetch(`${srv.base}/api/events`, { headers: auth, signal: ctrl.signal });
  const events = [];
  const reading = (async () => {
    const dec = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const name = frame.match(/^event: (.+)$/m)?.[1];
          const data = frame.match(/^data: (.+)$/m)?.[1];
          if (name && data) events.push({ name, data: JSON.parse(data) });
        }
      }
    } catch { /* aborted */ }
  })();
  const db = new DatabaseSync(path.join(srv.home, 'hermes', 'state.db'));
  const ts = Date.now() / 1000;
  db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)').run('quick-1', 'user', 'Und in Berlin?', ts);
  db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)').run('board-1', 'user', 'Und das Changelog?', ts);
  db.prepare('UPDATE sessions SET last_activity_at = ?, message_count = message_count + 1 WHERE id IN (?, ?)').run(ts, 'quick-1', 'board-1');
  db.close();
  const deadline = Date.now() + 8000;
  const seen = (name, id) => events.some((e) => e.name === name && e.data.id === id);
  while (Date.now() < deadline && !(seen('quick', 'quick-1') && seen('session', 'board-1'))) await new Promise((r) => setTimeout(r, 100));
  ctrl.abort();
  await reading;
  assert.ok(seen('quick', 'quick-1'), 'quick event for the Chat-tab session');
  assert.ok(seen('session', 'board-1'), 'session event for the board chat');
  assert.ok(!seen('session', 'quick-1'), 'no board card event for the Chat-tab session');
  assert.ok(!seen('quick', 'board-1'), 'no feed event for the board chat');
  const q = events.find((e) => e.name === 'quick' && e.data.id === 'quick-1').data;
  assert.equal(q.replies, 4, 'the new message counts as a reply');
});
