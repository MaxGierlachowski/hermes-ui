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
  assert.equal(work.path, path.join(tmp, 'projects', 'allgemein', 'work'), 'folders by Bereich');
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

test('agents: create one with logo and description, edit its soul', async () => {
  let r = await api('GET', '/api/profiles');
  assert.equal(r.body.supported, true);
  assert.equal(r.body.active, 'default');
  assert.equal(r.body.bereich, 'general');

  assert.equal((await api('POST', '/api/profiles', { name: 'Bad Name' })).status, 400);
  r = await api('POST', '/api/bereiche', { name: 'Arbeit' });
  assert.equal(r.status, 200);
  const arbeit = r.body.bereich.id;
  assert.equal((await api('POST', '/api/bereiche', { name: 'arbeit' })).status, 400, 'names are unique');
  r = await api('POST', '/api/profiles', { name: 'work', description: 'Client projects', avatar: PNG, bereich: arbeit });
  assert.equal(r.status, 200);
  r = await api('GET', '/api/profiles');
  const work = r.body.profiles.find((p) => p.name === 'work');
  assert.equal(work.description, 'Client projects');
  assert.equal(work.hasAvatar, true);
  assert.equal(work.bereich, arbeit);
  r = await api('GET', '/api/profiles/work/avatar');
  assert.equal(r.status, 200);
  assert.equal(r.body.subarray(1, 4).toString(), 'PNG');

  assert.equal((await api('PATCH', '/api/profiles/work', { soul: 'You help with client work.' })).status, 200);
  r = await api('GET', '/api/profiles/work');
  assert.equal(r.body.soul, 'You help with client work.');
  assert.deepEqual((await api('GET', '/api/agents')).body.agents.map((a) => a.name), ['default'], 'work belongs to another Bereich');
});

test('Bereiche: every agent of the active Bereich at once, labels shared, agent filter', async () => {
  const home = (await api('POST', '/api/labels', { name: 'Home', color: 'green' })).body.label;
  let r = await api('POST', '/api/profiles', { name: 'notes' });
  assert.equal(r.status, 200);
  r = await until(async () => { const a = (await api('GET', '/api/agents')).body; return a.agents.length === 2 && a.agents.every((x) => x.connected) ? a : null; });
  assert.deepEqual(r.agents.map((a) => a.name), ['default', 'notes'], 'a new agent joins the Bereich it was made in');

  const notesHome = await until(async () => (await gw.projectsOf('notes')).find((p) => p.name === 'Home'));
  assert.equal(notesHome.primary_path, home.path, 'the label exists in the new agent too, same folder');

  r = await api('POST', '/api/sessions', { text: 'note this', agent: 'notes', label: home.id });
  assert.equal(r.status, 200);
  const id = r.body.session.id;
  assert.equal(r.body.session.agent, 'notes');
  assert.equal(r.body.session.label, home.id, 'the label of the lead, whatever the project id in the agent');
  const create = gw.calls.filter((c) => c.method === 'session.create').at(-1);
  assert.equal(create.profile, 'notes', 'created over the agent\'s own connection');
  assert.equal(create.params.project_id, notesHome.id);
  await until(async () => (await api('GET', `/api/sessions/${id}`)).body.messages?.some((m) => /Echo from notes/.test(m.text)));

  r = await api('GET', '/api/sessions?limit=50');
  const byId = Object.fromEntries(r.body.sessions.map((s) => [s.id, s]));
  assert.equal(byId[id].agent, 'notes', 'one board over both agents');
  assert.equal(byId['old-1'].agent, 'default');
  r = await api('GET', '/api/sessions?limit=50&agents=notes');
  assert.deepEqual(r.body.sessions.map((s) => s.id), [id]);
  r = await api('GET', `/api/sessions?limit=50&agents=default&labels=${home.id}`);
  assert.equal(r.body.sessions.length, 0, 'agents AND labels');
  assert.equal((await api('GET', '/api/labels?counts=1')).body.counts[home.id], 1);

  r = await api('GET', '/api/profiles');
  for (const name of ['default', 'notes']) assert.ok(gw.calls.some((c) => c.method === 'profiles.configure' && c.params.name === name && c.params.ui_meta?.['hermes-bots']), `${name} is in bot mode (message_agent)`);

  r = await api('PATCH', `/api/labels/${home.id}`, { name: 'Haus' });
  assert.equal((await gw.projectsOf('notes')).find((p) => p.id === notesHome.id).name, 'Haus', 'a rename reaches every agent');
  await api('DELETE', `/api/labels/${home.id}`);
  assert.ok(!(await gw.projectsOf('notes')).some((p) => p.id === notesHome.id), 'so does a delete');
});

test('Bereiche: switch, lead, Bot Chat, routines, group chats, rename and delete', async () => {
  let r = await api('GET', '/api/bereiche');
  const arbeit = r.body.bereiche.find((b) => b.name === 'Arbeit');
  assert.deepEqual(arbeit.agents, ['work']);
  r = await api('POST', '/api/profiles', { name: 'helper', bereich: arbeit.id });
  assert.equal((await api('PATCH', `/api/bereiche/${arbeit.id}`, { lead: 'nobody' })).status, 400);
  assert.equal((await api('PATCH', `/api/bereiche/${arbeit.id}`, { lead: 'work' })).status, 200);

  r = await api('POST', '/api/bereiche/active', { id: arbeit.id });
  assert.equal(r.status, 200);
  assert.equal((await api('GET', '/api/profiles')).body.active, 'work', 'the lead leads');
  await until(async () => (await api('GET', '/api/agents')).body.agents.every((a) => a.connected));
  r = await api('GET', '/api/sessions');
  assert.ok(!r.body.sessions.some((s) => s.id === 'old-1'), 'only the chats of this Bereich');

  r = await api('POST', '/api/agents/helper/bot-chat');
  const bot = r.body.id;
  assert.ok(bot);
  assert.equal((await api('POST', '/api/agents/helper/bot-chat')).body.id, bot, 'one Bot Chat per agent');
  assert.equal(gw.calls.find((c) => c.method === 'session.create' && c.params.title === 'Bot Chat').profile, 'helper');
  assert.equal((await api('GET', '/api/agents')).body.agents.find((a) => a.name === 'helper').botChat, bot);
  assert.equal((await api('POST', '/api/agents/default/bot-chat')).status, 404, 'not an agent of this Bereich');

  r = await api('POST', '/api/agents/helper/routines', { name: 'Daily', schedule: '0 9 * * *', prompt: 'Plan the day', botChat: true });
  assert.equal(r.status, 200);
  const job = r.body.job_id;
  r = await api('GET', '/api/agents/helper/routines');
  assert.equal(r.body.jobs[0].deliver, 'bot-chat');
  assert.equal((await api('GET', '/api/agents/work/routines')).body.jobs.length, 0, 'routines are per agent');
  await api('POST', `/api/agents/helper/routines/${job}`, { action: 'pause' });
  assert.equal((await api('GET', '/api/agents/helper/routines')).body.jobs[0].enabled, false);
  await api('DELETE', `/api/agents/helper/routines/${job}`);
  assert.equal((await api('GET', '/api/agents/helper/routines')).body.jobs.length, 0);

  assert.equal((await api('POST', '/api/groups', { members: ['work', 'notes'] })).status, 400, 'members from another Bereich');
  r = await api('POST', '/api/groups', { name: 'Team', members: ['work', 'helper'] });
  assert.equal(r.status, 200);
  const room = r.body.room.room_id;
  assert.deepEqual((await api('GET', '/api/groups')).body.rooms.map((x) => x.name), ['Team']);
  await api('POST', `/api/groups/${room}/messages`, { text: '@helper hi' });
  r = await api('GET', `/api/groups/${room}?since=0`);
  assert.deepEqual(r.body.events.map((e) => e.kind), ['message.user', 'message.member'], 'only the mentioned agent answers');
  assert.equal(r.body.events[1].actor.profile, 'helper');
  await api('PATCH', `/api/groups/${room}`, { name: 'Kernteam' });
  assert.equal((await api('GET', '/api/groups')).body.rooms[0].name, 'Kernteam');
  await api('DELETE', `/api/groups/${room}`);
  assert.equal((await api('GET', '/api/groups')).body.rooms.length, 0);

  assert.equal((await api('PATCH', `/api/bereiche/${arbeit.id}`, { name: 'Job' })).status, 200);
  r = await api('GET', '/api/profiles');
  assert.ok(r.body.profiles.filter((p) => p.bereich === arbeit.id).length === 2);
  assert.equal((await api('GET', '/api/agents')).body.bereich.name, 'Job');

  assert.equal((await api('DELETE', '/api/bereiche/general')).status, 400);
  assert.equal((await api('DELETE', `/api/bereiche/${arbeit.id}`)).status, 200);
  r = await api('GET', '/api/bereiche');
  assert.deepEqual(r.body.bereiche.map((b) => b.id), ['general'], 'its agents went back to Allgemein');
  assert.ok((await api('GET', '/api/sessions')).body.sessions.some((s) => s.id === 'old-1'));
  await api('POST', '/api/profiles/active', { name: 'default' });
});

test('agents: guided setup starts a chat in the new agent', async () => {
  const r = await api('POST', '/api/profiles', { name: 'research', description: 'Papers', setup: true });
  assert.equal(r.status, 200);
  assert.ok(r.body.sessionId);
  assert.equal((await api('GET', '/api/profiles')).body.active, 'default', 'it joins the Bereich, the lead stays');
  const thread = await until(async () => { const t = await api('GET', `/api/sessions/${r.body.sessionId}`); return t.body.messages?.length ? t.body : null; });
  assert.match(thread.messages[0].text, /research/);
  assert.match(thread.messages[0].text, /SOUL\.md/);
  assert.equal(gw.calls.find((c) => c.method === 'prompt.submit' && c.params.session_id === r.body.sessionId).profile, 'research');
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
