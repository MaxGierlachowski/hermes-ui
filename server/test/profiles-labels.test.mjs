// Projects (Hermes profiles) and labels (Hermes projects), ADR 0024: the real server against a gateway
// shaped after Hermes' contracts (helpers/fake-gateway.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './helpers/server.mjs';
import { fakeGateway } from './helpers/fake-gateway.mjs';
import { labelOfRow, slugify } from '../src/labels.mjs';
import { labelColorOf } from '../../shared/labels.ts';

const TOKEN = 'test-token-projects';
// A 1×1 PNG.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('labelOfRow: project_id first, else the closest project folder around the cwd, else default', () => {
  const projects = [
    { id: 'p_app', folders: [{ path: '/code/app' }] },
    { id: 'p_web', folders: [{ path: '/code/app/web' }] },
  ];
  assert.equal(labelOfRow({ project_id: 'p_app', cwd: '/code/app/web' }, projects), 'p_app');
  assert.equal(labelOfRow({ cwd: '/code/app/web/src' }, projects), 'p_web');
  assert.equal(labelOfRow({ cwd: '/code/app' }, projects), 'p_app');
  assert.equal(labelOfRow({ cwd: '/code/application' }, projects), 'default');
  assert.equal(labelOfRow({ project_id: 'p_gone', cwd: '/home/x' }, projects), 'default');
  assert.equal(labelOfRow({}, projects), 'default');
});

test('labelColorOf: our hex values map back, foreign colours to the nearest swatch', () => {
  assert.equal(labelColorOf('#3b82f6'), 'blue');
  assert.equal(labelColorOf('#f43f5e'), 'red');
  assert.equal(labelColorOf('hsl(120 60% 45%)'), 'green');
  assert.equal(labelColorOf(null), 'gray');
  assert.equal(labelColorOf('nonsense'), 'gray');
  assert.equal(slugify('Projekt Ä / Work'), 'projekt-a-work');
});

let tmp, home, gw, srv;
const api = async (method, url, body) => {
  const res = await fetch(`${srv.base}${url}`, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
};
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-projects-'));
  home = path.join(tmp, 'hermes');
  gw = await fakeGateway(home);
  const db = await gw.db('default');
  db.prepare("INSERT INTO sessions (id, source, title, started_at, last_activity_at, message_count, cwd) VALUES ('old-1', 'cli', 'An older chat', 1, 2, 1, '/somewhere')").run();
  db.prepare("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('old-1', 'user', 'hello', 1)").run();
  srv = await startServer({ HERMES_UI_TOKEN: TOKEN, HERMES_HOME: home, HERMES_UI_PROJECTS_DIR: path.join(tmp, 'projects') });
  await until(async () => (await api('GET', '/api/health')).body.gateway);
});
after(async () => { if (process.env.SHOW_LOG) console.log(srv?.log()); await srv?.stop(); await gw?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('labels: Default always, Hermes projects with their own folder, one label per new chat', async () => {
  let r = await api('GET', '/api/labels');
  assert.equal(r.body.supported, true);
  assert.deepEqual(r.body.labels.map((l) => l.id), ['default']);

  r = await api('POST', '/api/labels', { name: 'Work', color: 'blue' });
  assert.equal(r.status, 200);
  const work = r.body.label;
  assert.equal(work.name, 'Work');
  assert.equal(work.color, 'blue');
  assert.equal(work.path, path.join(tmp, 'projects', 'default', 'work'));
  assert.ok(fs.existsSync(work.path));
  assert.equal((await gw.projectsOf('default'))[0].color, '#3b82f6', 'Hermes keeps the palette hex');

  assert.equal((await api('POST', '/api/labels', { name: 'work' })).status, 400, 'names are unique, case ignored');
  assert.equal((await api('POST', '/api/labels', { name: 'Default' })).status, 400);
  assert.equal((await api('POST', '/api/labels', { name: 'X', color: '#123456' })).status, 400, 'only palette colours');

  r = await api('POST', '/api/sessions', { text: 'in work', label: work.id });
  assert.equal(r.status, 200);
  assert.equal(r.body.session.label, work.id);
  const create = gw.calls.filter((c) => c.method === 'session.create').at(-1);
  assert.equal(create.params.cwd, work.path);
  assert.equal(create.params.project_id, work.id);

  r = await api('POST', '/api/sessions', { text: 'no label' });
  assert.equal(r.body.session.label, 'default');
  assert.equal((await api('POST', '/api/sessions', { text: 'x', label: 'p_nope' })).status, 400);

  r = await api('POST', '/api/sessions', { text: 'a draft', draft: true, label: work.id });
  assert.equal(r.body.session.label, work.id);

  r = await api('GET', '/api/labels?counts=1');
  assert.equal(r.body.counts[work.id], 2, 'the started chat and the draft');
  assert.ok(r.body.counts.default >= 2);

  r = await api('GET', '/api/sessions');
  const byId = Object.fromEntries(r.body.sessions.map((s) => [s.id, s]));
  assert.equal(byId['old-1'].label, 'default', 'an existing chat is Default');

  r = await api('GET', `/api/sessions?limit=50&labels=${work.id}`);
  assert.equal(r.body.sessions.length, 2, 'the label filter keeps only its chat and draft');
  assert.ok(r.body.sessions.every((s) => s.label === work.id));
  r = await api('GET', `/api/sessions?limit=50&labels=default,${work.id}`);
  assert.ok(r.body.sessions.some((s) => s.id === 'old-1') && r.body.sessions.some((s) => s.label === work.id), 'labels combine with OR');

  r = await api('PATCH', `/api/labels/${work.id}`, { name: 'Client work', color: 'green' });
  assert.equal(r.body.label.name, 'Client work');
  assert.equal(r.body.label.color, 'green');
  assert.equal((await api('PATCH', '/api/labels/default', { name: 'x' })).status, 400);
  assert.equal((await api('DELETE', '/api/labels/default')).status, 400);

  assert.equal((await api('DELETE', `/api/labels/${work.id}`)).status, 200);
  r = await api('GET', '/api/sessions');
  assert.ok(r.body.sessions.every((s) => s.label === 'default'), 'chats of a deleted label are Default');
  assert.ok(fs.existsSync(work.path), 'the folder stays');
});

test('projects: create a profile with logo and description, edit its soul, switch the board to it and back', async () => {
  let r = await api('GET', '/api/profiles');
  assert.equal(r.body.supported, true);
  assert.equal(r.body.active, 'default');

  assert.equal((await api('POST', '/api/profiles', { name: 'Bad Name' })).status, 400);
  r = await api('POST', '/api/profiles', { name: 'work', description: 'Client projects', avatar: PNG });
  assert.equal(r.status, 200);
  r = await api('GET', '/api/profiles');
  const work = r.body.profiles.find((p) => p.name === 'work');
  assert.equal(work.description, 'Client projects');
  assert.equal(work.hasAvatar, true);
  assert.equal(work.active, false);
  r = await api('GET', '/api/profiles/work/avatar');
  assert.equal(r.status, 200);
  assert.equal(r.body.subarray(1, 4).toString(), 'PNG');

  assert.equal((await api('PATCH', '/api/profiles/work', { soul: 'You help with client work.' })).status, 200);
  r = await api('GET', '/api/profiles/work');
  assert.equal(r.body.soul, 'You help with client work.');

  r = await api('POST', '/api/profiles/active', { name: 'work' });
  assert.equal(r.body.active, 'work');
  r = await api('GET', '/api/sessions');
  assert.deepEqual(r.body.sessions, [], 'the work profile has its own, empty board');
  assert.equal((await api('GET', '/api/labels')).body.profile, 'work');

  r = await api('POST', '/api/sessions', { text: 'hello work' });
  const id = r.body.session.id;
  assert.equal(gw.calls.filter((c) => c.method === 'session.create').at(-1).profile, 'work', 'created over the work profile ticket');
  await until(async () => (await api('GET', `/api/sessions/${id}`)).body.messages?.some((m) => /Echo from work/.test(m.text)));

  r = await api('POST', '/api/profiles/active', { name: 'default' });
  r = await api('GET', '/api/sessions');
  assert.ok(r.body.sessions.some((s) => s.id === 'old-1'));
  assert.ok(!r.body.sessions.some((s) => s.id === id));
  assert.equal(JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'profile.json'), 'utf8')).active, 'default');
});

test('projects: guided setup starts a chat in the new profile', async () => {
  const r = await api('POST', '/api/profiles', { name: 'research', description: 'Papers', setup: true });
  assert.equal(r.status, 200);
  assert.ok(r.body.sessionId);
  assert.equal((await api('GET', '/api/profiles')).body.active, 'research');
  const thread = await until(async () => { const t = await api('GET', `/api/sessions/${r.body.sessionId}`); return t.body.messages?.length ? t.body : null; });
  assert.match(thread.messages[0].text, /research/);
  assert.match(thread.messages[0].text, /SOUL\.md/);
  await api('POST', '/api/profiles/active', { name: 'default' });
});

test('projects: a profile the gateway does not serve is refused, nothing switches', async () => {
  gw.setMultiplex(false);
  const r = await api('POST', '/api/profiles/active', { name: 'work' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /multiplex_profiles/);
  assert.equal((await api('GET', '/api/profiles')).body.active, 'default');
  assert.ok((await api('GET', '/api/sessions')).body.sessions.some((s) => s.id === 'old-1'));
  gw.setMultiplex(true);
  assert.equal((await api('POST', '/api/profiles/active', { name: 'missing' })).status, 404);
});

test('an older gateway without projects.*: only Default, a label choice is refused', async () => {
  const home2 = path.join(tmp, 'hermes-old');
  const old = await fakeGateway(home2, { projects: false, profiles: false });
  const srv2 = await startServer({ HERMES_UI_TOKEN: TOKEN, HERMES_HOME: home2 });
  try {
    const call = (method, url, body) => fetch(`${srv2.base}${url}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json() }));
    await until(async () => (await call('GET', '/api/health')).body.gateway);
    let r = await call('GET', '/api/labels');
    assert.equal(r.body.supported, false);
    assert.deepEqual(r.body.labels.map((l) => l.id), ['default']);
    assert.equal((await call('POST', '/api/labels', { name: 'Work' })).status, 400);
    r = await call('GET', '/api/profiles');
    assert.equal(r.body.supported, false);
    assert.deepEqual(r.body.profiles.map((p) => p.name), ['default']);
    r = await call('POST', '/api/sessions', { text: 'hi' });
    assert.equal(r.body.session.label, 'default');
  } finally { await srv2.stop(); await old.stop(); }
});
