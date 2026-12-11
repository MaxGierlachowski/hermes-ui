// The plugin host (src/plugins/, ADR 0015) end to end against the real server with the bundled example
// plugin (HERMES_UI_PLUGINS_DEV=on): auth, catalog, consent, settings without secrets in responses,
// capabilities, views, moves, actions, the approval flow of external actions, SSE and error isolation.
// The core alone (expiry, dev visibility, re-consent) is tested with in-memory adapters below.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './helpers/server.mjs';
import { createPluginCore, validateManifest } from '../src/plugins/core.mjs';
import { lintPluginSource, loadBundledPlugins, BUNDLED_DIR } from '../src/plugins/host.mjs';
import { definePlugin, boardView } from '../src/plugins/api.mjs';

const TOKEN = 'test-board-token-0123456789';
const auth = { Authorization: `Bearer ${TOKEN}` };
const CAPS = ['storage', 'inbox', 'hermes.chat'];

describe('plugin host over HTTP', () => {
  let srv;
  before(async () => { srv = await startServer({ HERMES_UI_TOKEN: TOKEN, HERMES_UI_PLUGINS_DEV: 'on' }); });
  after(() => srv?.stop());

  const req = async (method, p, body, headers = auth) => {
    const res = await fetch(srv.base + p, { method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  };
  const enable = () => req('PUT', '/api/plugins/example', { enabled: true, consent: CAPS });
  const board = async () => (await req('GET', '/api/plugins/example/tabs/example?v=1&lang=en')).json;

  test('every plugin route needs auth', async () => {
    for (const [method, p] of [['GET', '/api/plugins'], ['PUT', '/api/plugins/example'], ['GET', '/api/plugins/example/tabs/example'], ['GET', '/api/plugins/example/items/item-1'], ['POST', '/api/plugins/example/items/item-1/move'], ['POST', '/api/plugins/example/items/item-1/actions/publish']]) {
      const r = await req(method, p, method === 'GET' ? null : {}, {});
      assert.equal(r.status, 401, `${method} ${p}`);
    }
  });

  test('the catalog lists the example plugin, off until switched on', async () => {
    const { status, json } = await req('GET', '/api/plugins');
    assert.equal(status, 200);
    assert.equal(json.viewVersion, 1);
    const ex = json.plugins.find((x) => x.id === 'example');
    assert.ok(ex);
    assert.equal(ex.enabled, false);
    assert.equal(ex.state, 'off');
    assert.deepEqual(ex.capabilities, CAPS);
    assert.deepEqual(ex.granted, []);
    assert.deepEqual(ex.tabs, [{ id: 'plugin:example', tab: 'example', label: 'Example', icon: 'puzzle' }]);
    assert.deepEqual(ex.values.token, { configured: false });
    assert.equal((await req('GET', '/api/plugins/example/tabs/example')).status, 404);
  });

  test('switching on needs consent to every capability', async () => {
    const r = await req('PUT', '/api/plugins/example', { enabled: true });
    assert.equal(r.status, 409);
    assert.deepEqual(r.json.needsConsent, CAPS);
    const partial = await req('PUT', '/api/plugins/example', { enabled: true, consent: ['storage'] });
    assert.equal(partial.status, 409);
    assert.deepEqual(partial.json.needsConsent, ['inbox', 'hermes.chat']);
    const ok = await enable();
    assert.equal(ok.status, 200);
    assert.equal(ok.json.enabled, true);
    assert.equal(ok.json.state, 'ok');
    assert.deepEqual(ok.json.granted, CAPS);
  });

  test('settings round-trip; secrets are write-only and never in a response', async () => {
    await enable();
    const r = await req('PUT', '/api/plugins/example', { settings: { greeting: 'Hi', limit: 4, tags: ['a', ' b '] }, secrets: { token: 'sup3r-s3cret-value' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.values.greeting, 'Hi');
    assert.equal(r.json.values.limit, 4);
    assert.deepEqual(r.json.values.tags, ['a', 'b']);
    assert.deepEqual(r.json.values.token, { configured: true });
    assert.ok(!r.text.includes('sup3r-s3cret-value'));
    const list = await req('GET', '/api/plugins');
    assert.ok(!list.text.includes('sup3r-s3cret-value'));
    assert.deepEqual(list.json.plugins.find((x) => x.id === 'example').values.token, { configured: true });
    // On disk: the config has no secret, the secrets file is private.
    const conf = fs.readFileSync(path.join(srv.dataDir, 'plugins', 'config.json'), 'utf8');
    assert.ok(!conf.includes('sup3r-s3cret-value'));
    const st = fs.statSync(path.join(srv.dataDir, 'plugins', 'secrets.json'));
    assert.equal(st.mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(srv.dataDir, 'plugins', 'config.json')).mode & 0o777, 0o600);
    // Clear it again.
    const cleared = await req('PUT', '/api/plugins/example', { secrets: { token: null } });
    assert.deepEqual(cleared.json.values.token, { configured: false });
  });

  test('invalid settings are refused', async () => {
    for (const body of [{ settings: { nope: 1 } }, { settings: { limit: 99 } }, { settings: { mode: 'loud' } }, { settings: { token: 'x' } }, { secrets: { greeting: 'x' } }, { settings: { greeting: 5 } }]) {
      const r = await req('PUT', '/api/plugins/example', body);
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  });

  test('board and detail views (viewVersion 1)', async () => {
    await enable();
    await req('POST', '/api/plugins/example/tabs/example/actions/reset', {});
    const b = await board();
    assert.equal(b.kind, 'board');
    assert.equal(b.viewVersion, 1);
    assert.deepEqual(b.columns.map((c) => c.id), ['todo', 'doing', 'done']);
    assert.ok(b.cards.length >= 3);
    const d = (await req('GET', '/api/plugins/example/items/item-1?lang=de')).json;
    assert.equal(d.kind, 'detail');
    assert.ok(d.revision);
    assert.deepEqual(d.sections.map((s) => s.type), ['markdown', 'facts', 'checklist', 'draft', 'feedback', 'buttons', 'future-section']);
    assert.equal(d.sections[0].title, 'Notizen');
    assert.equal((await req('GET', '/api/plugins/example/items/nope')).status, 404);
  });

  test('"open as chat" creates a draft chat in New Task that nothing has run yet', async () => {
    await enable();
    const r = await req('POST', '/api/plugins/example/items/item-1/actions/chat', {});
    assert.equal(r.status, 200);
    assert.match(r.json.chat.sessionId, /^draft:/);
    const s = (await req('GET', `/api/sessions/${encodeURIComponent(r.json.chat.sessionId)}`)).json;
    assert.equal(s.session.column, 'new');
    assert.equal(s.session.draft, true);
    assert.match(s.messages[0].text, /About "Water the plants"/);
    // Again: the same chat (ctx.hermes.findChat); discarded, the next one is new.
    assert.equal((await req('POST', '/api/plugins/example/items/item-1/actions/chat', {})).json.chat.sessionId, r.json.chat.sessionId);
    assert.equal((await req('POST', `/api/sessions/${encodeURIComponent(r.json.chat.sessionId)}/column`, { column: 'done' })).json.removed, r.json.chat.sessionId);
    const again = (await req('POST', '/api/plugins/example/items/item-1/actions/chat', {})).json.chat.sessionId;
    assert.match(again, /^draft:/);
    assert.notEqual(again, r.json.chat.sessionId);
  });

  test('a capability the plugin did not ask for is refused', async () => {
    await enable();
    const r = await req('POST', '/api/plugins/example/items/item-1/actions/notify', {});
    assert.equal(r.status, 409); // never 403: clients read that as "device not authorized"
    assert.match(r.json.error, /capability push not granted/);
  });

  test('move a card; an unknown column is refused', async () => {
    await enable();
    assert.equal((await req('POST', '/api/plugins/example/items/item-2/move', { to: 'done' })).status, 200);
    assert.equal((await board()).cards.find((c) => c.id === 'item-2').column, 'done');
    assert.equal((await req('POST', '/api/plugins/example/items/item-2/move', { to: 'nowhere' })).status, 400);
    assert.equal((await req('POST', '/api/plugins/example/items/item-2/move', { to: '../x' })).status, 400);
  });

  test('an internal action runs and returns the new view', async () => {
    await enable();
    const r = await req('POST', '/api/plugins/example/items/item-1/actions/note', { input: { note: 'remember the milk' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.match(r.json.view.sections[0].text, /remember the milk/);
    assert.equal((await req('POST', '/api/plugins/example/items/item-1/actions/note', { input: { note: '' } })).status, 400);
    assert.equal((await req('POST', '/api/plugins/example/items/item-1/actions/nope', {})).status, 404);
    assert.equal((await req('POST', '/api/plugins/example/items/item-1/actions/note', { input: { note: 'x' }, approval: 'abc' })).status, 400);
  });

  test('an external action needs a valid, unused approval bound to the item', async () => {
    await enable();
    await req('POST', '/api/plugins/example/tabs/example/actions/reset', {});
    const url = '/api/plugins/example/items/item-3/actions/publish';
    const input = { draft: { to: 'team@example.com', cc: '', subject: 'Hello', body: 'Text' } };
    // Without approval: nothing happens, a token with a summary comes back.
    const first = await req('POST', url, { input });
    assert.equal(first.status, 200);
    assert.equal(first.json.needsApproval, true);
    assert.match(first.json.approval.summary, /Publish "Hello" to team@example\.com/);
    assert.ok(first.json.approval.token.length >= 20);
    assert.ok(first.json.approval.expiresAt > Date.now());
    assert.ok(!(await board()).cards.find((c) => c.id === 'item-3').badges.some((b) => b.label === 'Published'));
    // A wrong token.
    assert.equal((await req('POST', url, { input, approval: 'not-a-token' })).status, 409);
    // A token for another item.
    assert.equal((await req('POST', '/api/plugins/example/items/item-1/actions/publish', { input, approval: first.json.approval.token })).status, 409);
    // Different content than approved: refused, and the token is used up.
    const changed = await req('POST', url, { input: { draft: { ...input.draft, body: 'Other text' } }, approval: first.json.approval.token });
    assert.equal(changed.status, 409);
    assert.equal((await req('POST', url, { input, approval: first.json.approval.token })).status, 409);
    // The right one runs once.
    const third = await req('POST', url, { input });
    const ok = await req('POST', url, { input, approval: third.json.approval.token });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);
    assert.equal((await board()).cards.find((c) => c.id === 'item-3').column, 'done');
    assert.equal((await req('POST', url, { input, approval: third.json.approval.token })).status, 409);
    // The audit entry in the inbox.
    const inbox = (await req('GET', '/api/inbox')).json;
    const entry = inbox.items.find((x) => x.source === 'plugin' && x.plugin === 'example' && /Publish "Hello"/.test(x.title));
    assert.ok(entry, 'audit entry');
    assert.equal(entry.kind, 'automation');
    assert.equal(entry.group, 'Example');
    assert.equal(entry.pluginItem, 'item-3');
    assert.match(entry.text, /publish · token/);
  });

  test('an approval is bound to the item revision', async () => {
    await enable();
    await req('POST', '/api/plugins/example/tabs/example/actions/reset', {});
    const url = '/api/plugins/example/items/item-2/actions/publish';
    const a = await req('POST', url, {});
    await req('POST', '/api/plugins/example/items/item-2/actions/note', { input: { note: 'changed after the approval' } });
    const r = await req('POST', url, { approval: a.json.approval.token });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /changed since it was approved/);
  });

  test('the external action disappears when its setting is off', async () => {
    await enable();
    await req('PUT', '/api/plugins/example', { settings: { allowPublish: false } });
    const d = (await req('GET', '/api/plugins/example/items/item-1')).json;
    assert.ok(!d.sections.find((s) => s.type === 'buttons').buttons.some((b) => b.action === 'publish'));
    assert.equal((await req('POST', '/api/plugins/example/items/item-1/actions/publish', {})).status, 409);
    await req('PUT', '/api/plugins/example', { settings: { allowPublish: true } });
  });

  test('plugin events reach the event stream', async () => {
    await enable();
    const ac = new AbortController();
    const res = await fetch(`${srv.base}/api/events`, { headers: auth, signal: ac.signal });
    const reader = res.body.getReader();
    let buf = '';
    const seen = (async () => {
      const dec = new TextDecoder();
      while (!/event: plugin\ndata: \{"plugin":"example","type":"items","ids":\["item-1"\]\}/.test(buf)) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value);
      }
      return buf;
    })();
    await new Promise((r) => setTimeout(r, 100));
    await req('POST', '/api/plugins/example/items/item-1/move', { to: 'doing' });
    const out = await Promise.race([seen, new Promise((r) => setTimeout(() => r('timeout'), 3000))]);
    ac.abort();
    assert.match(out, /event: plugin/);
  });

  test('a crashing plugin does not take the host down', async () => {
    await enable();
    const r = await req('POST', '/api/plugins/example/items/item-1/actions/crash', {});
    assert.equal(r.status, 502);
    assert.match(r.json.error, /boom/);
    assert.equal((await req('GET', '/api/plugins')).status, 200);
    assert.equal((await req('GET', '/api/sessions')).status, 200);
    // A view that throws, and a timer that throws.
    await req('PUT', '/api/plugins/example', { settings: { failBoard: true, failTimer: true } });
    assert.equal((await req('GET', '/api/plugins/example/tabs/example')).status, 502);
    await new Promise((r2) => setTimeout(r2, 300));
    assert.equal((await req('GET', '/api/health')).status, 200);
    assert.match(srv.log(), /scheduled boom/);
    await req('PUT', '/api/plugins/example', { settings: { failBoard: false, failTimer: false } });
    assert.equal((await req('GET', '/api/plugins/example/tabs/example')).status, 200);
  });

  test('the plugin keeps its data in its own folder, private', async () => {
    await enable();
    const st = fs.statSync(path.join(srv.dataDir, 'plugins', 'example', 'items.json'));
    assert.equal(st.mode & 0o777, 0o600);
  });

  test('switching off stops it; its routes answer 404', async () => {
    const r = await req('PUT', '/api/plugins/example', { enabled: false });
    assert.equal(r.json.state, 'off');
    assert.equal((await req('GET', '/api/plugins/example/tabs/example')).status, 404);
  });
});

describe('plugin host: config from earlier runs', () => {
  test('a plugin asking for more than was granted waits for consent again', async () => {
    const srv = await startServer({ HERMES_UI_TOKEN: TOKEN, HERMES_UI_PLUGINS_DEV: 'on' }, {
      data: { 'plugins/config.json': { version: 1, plugins: { example: { enabled: true, granted: ['storage'], settings: {} } } } },
    });
    try {
      const get = (p, init = {}) => fetch(srv.base + p, { ...init, headers: { ...auth, 'Content-Type': 'application/json' } });
      const ex = (await (await get('/api/plugins')).json()).plugins.find((x) => x.id === 'example');
      assert.equal(ex.state, 'consent');
      assert.match(ex.message, /inbox/);
      assert.equal((await get('/api/plugins/example/tabs/example')).status, 409);
      const ok = await (await get('/api/plugins/example', { method: 'PUT', body: JSON.stringify({ consent: CAPS }) })).json();
      assert.equal(ok.state, 'ok');
      assert.equal((await get('/api/plugins/example/tabs/example')).status, 200);
    } finally { await srv.stop(); }
  });

  test('dev plugins are hidden without HERMES_UI_PLUGINS_DEV; HERMES_UI_PLUGINS=off lists nothing', async () => {
    const a = await startServer({ HERMES_UI_TOKEN: TOKEN });
    try {
      const list = await (await fetch(`${a.base}/api/plugins`, { headers: auth })).json();
      assert.equal(list.enabled, true);
      assert.ok(!list.plugins.some((x) => x.id === 'example'));
      assert.equal((await fetch(`${a.base}/api/plugins/example`, { method: 'PUT', headers: auth, body: '{"enabled":true}' })).status, 404);
    } finally { await a.stop(); }
    const b = await startServer({ HERMES_UI_TOKEN: TOKEN, HERMES_UI_PLUGINS: 'off' });
    try {
      const list = await (await fetch(`${b.base}/api/plugins`, { headers: auth })).json();
      assert.deepEqual(list, { plugins: [], viewVersion: 1, enabled: false });
    } finally { await b.stop(); }
  });
});

describe('plugin modules import only api.mjs', () => {
  const pluginFiles = () => fs.readdirSync(BUNDLED_DIR, { withFileTypes: true }).filter((d) => d.isDirectory())
    .flatMap((d) => fs.readdirSync(path.join(BUNDLED_DIR, d.name)).filter((f) => f.endsWith('.mjs')).map((f) => path.join(BUNDLED_DIR, d.name, f)));

  test('every bundled plugin module passes the import check', () => {
    const files = pluginFiles();
    assert.ok(files.length >= 2);
    for (const f of files) assert.deepEqual(lintPluginSource(fs.readFileSync(f, 'utf8'), f), [], f);
  });

  test('the check catches other imports and ambient authority', () => {
    const f = path.join(BUNDLED_DIR, 'x', 'server.mjs');
    const bad = {
      "import fs from 'node:fs';": /node:fs/,
      "import { x } from '../../src/store.mjs';": /store\.mjs/,
      "import a from '../other/server.mjs';": /other/,
      "export { y } from 'some-package';": /some-package/,
      'const m = await import("./x.mjs");': /dynamic import/,
      'const k = process.env.KEY;': /process/,
      "await fetch('https://example.com');": /fetch/,
      'globalThis.x = 1;': /globalThis/,
      'eval("1");': /eval/,
    };
    for (const [src, re] of Object.entries(bad)) assert.match(lintPluginSource(src, f).join('\n'), re, src);
    assert.deepEqual(lintPluginSource("import { definePlugin } from '../../src/plugins/api.mjs';\nimport d from './demo.mjs';\n// process.env in a comment is fine\n", f), []);
  });

  test('bundled manifests are valid and load', async () => {
    const loaded = await loadBundledPlugins(BUNDLED_DIR);
    assert.ok(loaded.length >= 1);
    for (const p of loaded) {
      assert.equal(p.error, undefined, p.manifest.id);
      assert.deepEqual(validateManifest(p.manifest, p.manifest.id), []);
    }
  });

  test('manifest validation', () => {
    const ok = { id: 'x', name: 'X', version: '1.0.0', apiVersion: 1, capabilities: [], tabs: [] };
    assert.deepEqual(validateManifest(ok, 'x'), []);
    assert.ok(validateManifest({ ...ok, id: 'X!' }).length);
    assert.ok(validateManifest(ok, 'y').length);
    assert.ok(validateManifest({ ...ok, capabilities: ['network'] }).length);
    assert.ok(validateManifest({ ...ok, apiVersion: 2 }).length);
    assert.ok(validateManifest({ ...ok, tabs: [{ id: 't', label: 'T', view: 'iframe' }] }).length);
    assert.ok(validateManifest({ ...ok, settings: [{ key: 's', type: 'secret', label: 'S', default: 'x' }] }).length);
  });
});

describe('plugin core with in-memory adapters', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  async function core({ dev = true, now = () => Date.now(), config = { plugins: { example: { enabled: true, granted: CAPS, settings: {} } } } } = {}) {
    const [ex] = (await loadBundledPlugins(path.join(here, '..', 'plugins'))).filter((p) => p.manifest.id === 'example');
    const mem = new Map();
    const events = [];
    const c = createPluginCore({
      plugins: [ex],
      deps: {
        dev, now,
        config: { load: () => config, save: () => {} },
        secrets: { get: () => null, has: () => false, set: () => {} },
        storage: () => ({ get: async (k) => structuredClone(mem.get(k) ?? null), set: async (k, v) => { mem.set(k, structuredClone(v)); }, delete: async (k) => { mem.delete(k); }, list: async () => [...mem.keys()] }),
        broadcast: (e, d) => events.push([e, d]),
        inbox: () => null, push: () => null, audit: () => null,
        hermes: { connected: () => false, chat: async () => ({}), call: async () => ({}) },
        hash: (s) => s, token: () => `t${Math.random()}`, log: () => {},
      },
    });
    await c.startAll();
    return { c, events };
  }

  test('an approval expires', async () => {
    let t = 1_000_000;
    const { c } = await core({ now: () => t });
    const url = '/api/plugins/example/items/item-1/actions/publish';
    const a = await c.handle('POST', url, {});
    assert.equal(a.body.needsApproval, true);
    t += 5 * 60 * 1000 + 1;
    const r = await c.handle('POST', url, { approval: a.body.approval.token });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /expired/);
  });

  test('dev plugins are invisible without dev', async () => {
    const { c } = await core({ dev: false });
    assert.deepEqual((await c.handle('GET', '/api/plugins', null)).body.plugins, []);
    assert.equal((await c.handle('GET', '/api/plugins/example/tabs/example', null)).status, 404);
  });

  test('a client that knows an older view version is told to update', async () => {
    const { c } = await core();
    const r = await c.handle('GET', '/api/plugins/example/tabs/example', null, { query: new URLSearchParams('v=0.5') });
    assert.equal(r.status, 426);
  });

  test('status and item events are broadcast', async () => {
    const { c, events } = await core();
    await c.handle('POST', '/api/plugins/example/items/item-1/move', { to: 'done' });
    assert.ok(events.some(([e, d]) => e === 'plugin' && d.type === 'items' && d.ids[0] === 'item-1'));
    assert.ok(events.some(([e]) => e === 'plugins'));
  });
});

describe('board columns of a plugin board', () => {
  async function withPlugin(tab, board) {
    const manifest = { id: 'cols', name: 'Cols', version: '1.0.0', apiVersion: 1, capabilities: [], tabs: [tab] };
    assert.deepEqual(validateManifest(manifest, 'cols'), []);
    const c = createPluginCore({
      plugins: [{ manifest, definition: definePlugin({ board: async () => board }) }],
      deps: {
        dev: true, config: { load: () => ({ plugins: { cols: { enabled: true, granted: [], settings: {} } } }), save: () => {} },
        secrets: { get: () => null, has: () => false, set: () => {} }, storage: () => ({}), broadcast: () => {},
        inbox: () => null, push: () => null, audit: () => null, hermes: { connected: () => false, chat: async () => ({}), call: async () => ({}) },
        hash: (s) => s, token: () => 't', log: () => {},
      },
    });
    await c.startAll();
    return (await c.handle('GET', '/api/plugins/cols/tabs/cols', null)).body;
  }

  test('without columns a board gets the board columns (New, Doing, Waiting, Done) and moves like the board', async () => {
    const v = await withPlugin({ id: 'cols', label: 'Cols', view: 'board' }, boardView({ cards: [{ id: 'a', column: 'waiting', title: 'A' }] }));
    assert.deepEqual(v.columns.map((c) => c.id), ['new', 'doing', 'waiting', 'done']);
    assert.equal(v.boardColumns, true);
    assert.deepEqual(v.moves, { new: '*', doing: '*', waiting: '*', done: '*' });
  });

  test('own columns from the manifest tab or from the view; then no board look', async () => {
    const tab = { id: 'cols', label: 'Cols', view: 'board', columns: [{ id: 'todo', label: 'To do' }, { id: 'done', label: 'Done' }] };
    const fromManifest = await withPlugin(tab, boardView({ cards: [] }));
    assert.deepEqual(fromManifest.columns.map((c) => c.id), ['todo', 'done']);
    assert.equal(fromManifest.boardColumns, undefined);
    assert.equal(fromManifest.moves, undefined);
    const fromView = await withPlugin(tab, boardView({ columns: [{ id: 'x', label: 'X' }], cards: [] }));
    assert.deepEqual(fromView.columns.map((c) => c.id), ['x']);
    assert.ok(validateManifest({ id: 'cols', name: 'C', version: '1.0.0', apiVersion: 1, capabilities: [], tabs: [{ ...tab, columns: [{ id: 'Bad!', label: 'x' }] }] }, 'cols').length);
  });
});

describe('ctx.hermes.findChat (capability hermes.chat)', () => {
  async function withChat({ caps = ['hermes.chat'], findChat, arg }) {
    const manifest = { id: 'chats', name: 'Chats', version: '1.0.0', apiVersion: 1, capabilities: caps, tabs: [{ id: 'chats', label: 'Chats', view: 'board' }] };
    const asked = [];
    const c = createPluginCore({
      plugins: [{ manifest, definition: definePlugin({ board: async () => boardView({ cards: [] }), tabActions: { go: { effect: 'internal', run: async (ctx) => ({ message: JSON.stringify(await ctx.hermes.findChat(arg)) }) } } }) }],
      deps: {
        dev: true, config: { load: () => ({ plugins: { chats: { enabled: true, granted: caps, settings: {} } } }), save: () => {} },
        secrets: { get: () => null, has: () => false, set: () => {} }, storage: () => ({}), broadcast: () => {},
        inbox: () => null, push: () => null, audit: () => null,
        hermes: { connected: () => true, chat: async () => ({}), call: async () => ({}), ...(findChat ? { findChat: async (id) => { asked.push(id); return findChat(id); } } : {}) },
        hash: (s) => s, token: () => 't', log: () => {},
      },
    });
    await c.startAll();
    return { r: await c.handle('POST', '/api/plugins/chats/tabs/chats/actions/go', {}), asked };
  }

  test('the chat under its current id (a started draft followed), null when gone; refused without hermes.chat', async () => {
    const started = await withChat({ arg: 'draft:1', findChat: () => ({ sessionId: 'sess-1', extra: 'x' }) });
    assert.equal(started.r.body.message, JSON.stringify({ sessionId: 'sess-1' }));
    assert.deepEqual(started.asked, ['draft:1']);
    assert.equal((await withChat({ arg: 'draft:2', findChat: () => null })).r.body.message, 'null');
    const bad = await withChat({ arg: 42, findChat: () => ({ sessionId: 'x' }) });
    assert.equal(bad.r.body.message, 'null');
    assert.deepEqual(bad.asked, []);
    assert.equal((await withChat({ arg: 'draft:3' })).r.body.message, 'null');
    const none = await withChat({ caps: ['storage'], arg: 'draft:1', findChat: () => ({ sessionId: 'x' }) });
    assert.match(none.r.body.error, /capability hermes\.chat not granted/);
  });
});

describe('ctx.hermes.complete (capability hermes.llm)', () => {
  async function withLlm({ caps = ['hermes.llm'], granted = caps, run }) {
    const manifest = { id: 'llm', name: 'Llm', version: '1.0.0', apiVersion: 1, capabilities: caps, tabs: [{ id: 'llm', label: 'Llm', view: 'board' }] };
    assert.deepEqual(validateManifest(manifest, 'llm'), []);
    const calls = [];
    const c = createPluginCore({
      plugins: [{ manifest, definition: definePlugin({ board: async () => boardView({ cards: [] }), tabActions: { go: { effect: 'internal', run: async (ctx) => ({ message: JSON.stringify(await run(ctx)) }) } } }) }],
      deps: {
        dev: true, config: { load: () => ({ plugins: { llm: { enabled: true, granted, settings: {} } } }), save: () => {} },
        secrets: { get: () => null, has: () => false, set: () => {} }, storage: () => ({}), broadcast: () => {},
        inbox: () => null, push: () => null, audit: () => null,
        hermes: { connected: () => true, chat: async () => ({}), call: async (method, params, timeoutMs) => { calls.push([method, params, timeoutMs]); return { text: 'hi' }; } },
        hash: (s) => s, token: () => 't', log: () => {},
      },
    });
    await c.startAll();
    const r = await c.handle('POST', '/api/plugins/llm/tabs/llm/actions/go', {});
    return { r, calls };
  }

  test('one llm.oneshot call, no tools, bounded parameters; text out', async () => {
    const { r, calls } = await withLlm({ run: (ctx) => ctx.hermes.complete({ instructions: 'sys', input: 'x'.repeat(300_000), task: 'my_task', maxTokens: 99_999, temperature: 7, timeoutMs: 10 }) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.message, JSON.stringify({ text: 'hi' }));
    const [method, params, timeoutMs] = calls[0];
    assert.equal(method, 'llm.oneshot');
    assert.deepEqual(Object.keys(params).sort(), ['input', 'instructions', 'max_tokens', 'task', 'temperature']);
    assert.equal(params.input.length, 200_000);
    assert.equal(params.max_tokens, 16_000);
    assert.equal(params.temperature, 2);
    assert.equal(params.task, 'my_task');
    assert.equal(timeoutMs, 1000);
  });

  test('refused without the capability, an invalid task or empty text', async () => {
    const none = await withLlm({ caps: ['storage'], run: (ctx) => ctx.hermes.complete({ input: 'x' }) });
    assert.ok(none.r.status >= 400);
    assert.match(none.r.body.error, /capability hermes\.llm not granted/);
    assert.equal(none.calls.length, 0);
    const bad = await withLlm({ run: (ctx) => ctx.hermes.complete({ input: 'x', task: 'Bad Task!' }) });
    assert.match(bad.r.body.error, /invalid task/);
    const empty = await withLlm({ run: (ctx) => ctx.hermes.complete({ input: ' ' }) });
    assert.match(empty.r.body.error, /instructions or input is required/);
    assert.equal(empty.calls.length + bad.calls.length, 0);
  });
});
