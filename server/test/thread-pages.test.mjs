// GET /api/sessions/:id (latest window, ?around=) and /api/sessions/:id/messages?before= against a real
// server and state.db: page boundaries, input validation, and board media attached to the right message
// even when the page does not start at the beginning of the chat.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server.mjs';

const TOKEN = 'test-board-token-0123456789';
const auth = { Authorization: `Bearer ${TOKEN}` };
// 150 rows, ids 1..150: odd ids are user messages, even ids replies.
const messages = Array.from({ length: 150 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i + 1}` }));
// Sent from the board after row 10 (belongs to user row 11) and after row 140 (belongs to 141).
const media = [{ afterMsgId: 10, kind: 'image', url: '/api/media/s/early.png' }, { afterMsgId: 140, kind: 'image', url: '/api/media/s/late.png' }];
let srv;

before(async () => { srv = await startServer({ HERMES_UI_TOKEN: TOKEN }, { sessions: [{ id: 's', messages }], data: { 'board.json': { media: { s: media } } } }); });
after(() => srv?.stop());

const get = async (p) => {
  const res = await fetch(srv.base + p, { headers: auth });
  return { status: res.status, body: await res.json() };
};
const ids = (body) => body.messages.map((m) => m.id);
const withMedia = (body) => body.messages.filter((m) => m.attachments?.length).map((m) => [m.id, m.attachments.map((a) => a.url)]);

test('the thread opens with the latest 60 rows and hasMore', async () => {
  const { status, body } = await get('/api/sessions/s');
  assert.equal(status, 200);
  assert.deepEqual([ids(body)[0], ids(body).at(-1), ids(body).length], [91, 150, 60]);
  assert.equal(body.hasMore, true);
});

test('older pages page back from `before` until nothing is left', async () => {
  const p1 = (await get('/api/sessions/s/messages?before=91')).body;
  assert.deepEqual([ids(p1)[0], ids(p1).at(-1), p1.hasMore], [31, 90, true]);
  const p2 = (await get('/api/sessions/s/messages?before=31')).body;
  assert.deepEqual([ids(p2)[0], ids(p2).at(-1), p2.hasMore], [1, 30, false]);
});

test('board media land on their own message in every page, never on the first user row of a later page', async () => {
  assert.deepEqual(withMedia((await get('/api/sessions/s')).body), [[141, ['/api/media/s/late.png']]]);
  assert.deepEqual(withMedia((await get('/api/sessions/s/messages?before=91')).body), []);
  assert.deepEqual(withMedia((await get('/api/sessions/s/messages?before=31')).body), [[11, ['/api/media/s/early.png']]]);
});

test('limit is clamped to 1..200; before, limit and around must be integers', async () => {
  assert.deepEqual(ids((await get('/api/sessions/s/messages?before=91&limit=-5')).body), [90]);
  assert.equal(ids((await get('/api/sessions/s/messages?before=151&limit=1000')).body).length, 150);
  for (const q of ['before=abc', 'before=1.5', 'before=0', 'before=91&limit=x', 'before=91&limit=2.5']) {
    assert.equal((await get(`/api/sessions/s/messages?${q}`)).status, 400, q);
  }
  assert.equal((await get('/api/sessions/s/messages')).status, 400);
  assert.equal((await get('/api/sessions/s?around=x')).status, 400);
});

test('?around= widens the window back to a search hit, contiguous up to the newest row', async () => {
  const far = (await get('/api/sessions/s?around=50')).body;
  assert.deepEqual([ids(far)[0], ids(far).at(-1), far.hasMore], [40, 150, true]);
  const start = (await get('/api/sessions/s?around=5')).body;
  assert.deepEqual([ids(start)[0], ids(start).at(-1), start.hasMore], [1, 150, false]);
  // A hit inside the latest window changes nothing.
  assert.deepEqual(ids((await get('/api/sessions/s?around=120')).body)[0], 91);
});

test('drafts have no older pages; an unknown chat is a 404', async () => {
  assert.deepEqual((await get('/api/sessions/draft:x/messages?before=1')).body, { messages: [], hasMore: false });
  assert.equal((await get('/api/sessions/nope/messages?before=1')).status, 404);
});
