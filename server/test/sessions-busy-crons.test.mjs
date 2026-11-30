// hermes-ui #32: with heavy cron usage (thousands of cron and webhook sessions within days) the board must
// still list every real chat. Filtering happens in SQL before the LIMIT (src/store.mjs listSessions), so
// system rows never use up a page. End to end over HTTP, in token and in proxy mode, on a state.db with
// 8 000 system sessions that are all newer than the 340 chats.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, fakeHermesSchema } from './helpers/server.mjs';

const SECRET = 'test-proxy-secret-0123456789abcdef';
const TOKEN = 'test-board-token-0123456789';
const CHATS = 340;
const SYSTEM = { cron: 6000, webhook: 2000, kanban: 40, api_server: 20 };

async function busyState(file) {
  const db = await fakeHermesSchema(file);
  // Hermes has these indexes too; without them every card subquery scans all messages.
  db.exec('CREATE INDEX idx_messages_session ON messages(session_id, id)');
  const now = Date.now() / 1000;
  const addSession = db.prepare('INSERT INTO sessions (id, source, title, started_at, ended_at, last_activity_at, message_count) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const addMessage = db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)');
  db.exec('BEGIN');
  // Real chats: the oldest rows (3 to 5 days ago).
  for (let i = 0; i < CHATS; i++) {
    const at = now - 5 * 86400 + i * 300;
    addSession.run(`chat-${String(i).padStart(4, '0')}`, i % 3 ? 'cli' : 'telegram', `Chat ${i}`, at, null, at + 60, 2);
    addMessage.run(`chat-${String(i).padStart(4, '0')}`, 'user', `question ${i}`, at);
    addMessage.run(`chat-${String(i).padStart(4, '0')}`, 'assistant', `answer ${i}`, at + 60);
  }
  // System sessions: all newer than every chat (the last 2 days).
  let n = 0;
  for (const [source, count] of Object.entries(SYSTEM)) {
    for (let i = 0; i < count; i++, n++) {
      const at = now - 2 * 86400 + n * 20;
      const id = `${source}-${String(i).padStart(5, '0')}`;
      addSession.run(id, source, `${source} run ${i}`, at, at + 15, at + 15, 2);
      addMessage.run(id, 'user', `scheduled task ${i}`, at);
      addMessage.run(id, 'assistant', `done ${i}`, at + 15);
    }
  }
  db.exec('COMMIT');
  db.close();
}

const servers = {};
before(async () => {
  servers.token = await startServer({ HERMES_UI_TOKEN: TOKEN }, { stateDb: busyState });
  servers.proxy = await startServer({ HERMES_UI_AUTH: 'proxy', HERMES_UI_PROXY_SECRET: SECRET, HERMES_UI_BASE_PATH: '/hermes' }, { stateDb: busyState });
});
after(async () => { await servers.token?.stop(); await servers.proxy?.stop(); });

const modes = {
  token: { get: (p) => fetch(servers.token.base + p, { headers: { Authorization: `Bearer ${TOKEN}` } }) },
  proxy: { get: (p) => fetch(`${servers.proxy.base}/hermes${p}`, { headers: { 'X-Agentbox-User': 'owner', 'X-Agentbox-Proxy-Secret': SECRET } }) },
};

for (const [mode, { get }] of Object.entries(modes)) {
  test(`${mode}: a client without paging (legacy limit) gets 200 real chats, no system cards`, async () => {
    const t0 = Date.now();
    const res = await get('/api/sessions');
    assert.equal(res.status, 200);
    const { sessions, nextCursor } = await res.json();
    assert.equal(sessions.length, 200);
    assert.ok(sessions.every((c) => c.id.startsWith('chat-') && !c.system), 'only chats');
    assert.equal(sessions[0].id, `chat-${String(CHATS - 1).padStart(4, '0')}`, 'newest chat first');
    assert.ok(nextCursor);
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  });

  test(`${mode}: paging walks all ${CHATS} chats exactly once`, async () => {
    const seen = [];
    let cursor = null;
    for (let page = 0; page < 20; page++) {
      const res = await get(`/api/sessions?limit=50${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
      const body = await res.json();
      seen.push(...body.sessions.map((c) => c.id));
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    assert.equal(seen.length, CHATS);
    assert.equal(new Set(seen).size, CHATS);
    assert.ok(seen.every((id) => id.startsWith('chat-')));
  });

  test(`${mode}: system=1 shows the cron and webhook runs (newest first)`, async () => {
    const { sessions } = await (await get('/api/sessions?limit=200&system=1')).json();
    assert.equal(sessions.length, 200);
    assert.ok(sessions.every((c) => c.system));
    assert.ok(sessions.some((c) => c.source === 'api_server' || c.source === 'kanban'));
  });
}
