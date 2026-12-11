// Installing plugins from a ZIP or a URL (src/plugins/host.mjs, install.mjs, zip.mjs): staging without
// running anything, the archive checks (Zip-Slip, symlinks, bombs, limits), manifest and lint checks, GitHub
// URL resolution with an injected fetch, confirm/update/remove/reload, the log endpoint and a restart.
// The host runs in-process on a throwaway data dir; one test goes over HTTP against the real server.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPluginHost, BUNDLED_DIR } from '../src/plugins/host.mjs';
import { PluginError } from '../src/plugins/api.mjs';
import { resolvePackageUrl } from '../src/plugins/install.mjs';
import { makeZip } from './helpers/zip.mjs';
import { startServer } from './helpers/server.mjs';

const tmpDirs = [];
const tmpData = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-pkg-')); tmpDirs.push(d); return d; };
after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

const hosts = [];
after(async () => { for (const h of hosts) await h.stopAll(); });

async function makeHost({ dataDir = tmpData(), fetch, limits, now } = {}) {
  const lines = [];
  const h = await createPluginHost({
    cfg: { dataDir, plugins: { enabled: true, dev: true, dir: BUNDLED_DIR } },
    broadcast: () => {}, inbox: { add: () => null }, notify: () => {},
    gateway: { connected: false, call: async () => ({}) }, createDraft: () => 'draft:test',
    log: (level, id, msg) => lines.push(`${level} ${id}: ${msg}`),
    fetch: fetch || (async () => { throw new Error('no network in tests'); }), limits, now,
  });
  hosts.push(h);
  await h.startAll();
  const req = (method, p, body) => h.handle(method, p, body, { actor: 'tester', query: new URLSearchParams('v=1&lang=en') });
  return { h, dataDir, lines, req, pkg: path.join(dataDir, 'plugin-packages') };
}

const manifest = (o = {}) => ({
  id: 'hello', name: 'Hello', version: '1.0.0', apiVersion: 1, description: 'A test plugin',
  capabilities: ['storage'], tabs: [{ id: 'hello', label: 'Hello', view: 'board' }],
  settings: [{ key: 'token', type: 'secret', label: 'Token' }, { key: 'name', type: 'string', label: 'Name' }], ...o,
});
const SERVER = `import { definePlugin, boardView } from '../../src/plugins/api.mjs';
import { title } from './util.mjs';
export default definePlugin({
  async start(ctx) { ctx.log.info('hello started'); await ctx.storage.set('started', { ok: true }); },
  async board() { return boardView({ cards: [{ id: 'a', column: 'new', title: title() }] }); },
});
`;
const pkgZip = ({ title = 'v1', m = {}, prefix = '', server = SERVER, extra = [] } = {}) => makeZip([
  { name: `${prefix}plugin.json`, data: JSON.stringify(manifest(m)) },
  { name: `${prefix}server.mjs`, data: server },
  { name: `${prefix}util.mjs`, data: `export const title = () => ${JSON.stringify(title)};\n` },
  { name: `${prefix}assets/logo.txt`, data: 'logo', store: true },
  ...extra,
]);
const upload = (buf, name = 'hello.zip') => ({ file: { name, data: buf.toString('base64') } });
const stagingEntries = (pkg) => { try { return fs.readdirSync(path.join(pkg, '.staging')); } catch { return []; } };

async function installHello(t, opts = {}) {
  const s = await t.req('POST', '/api/plugins/install', upload(pkgZip(opts)));
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const c = await t.req('POST', '/api/plugins/install/confirm', { token: s.body.token, replace: opts.replace });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  return { staged: s.body, plugin: c.body.plugin };
}
const enableHello = (t) => t.req('PUT', '/api/plugins/hello', { enabled: true, consent: ['storage'] });

describe('install from a ZIP', () => {
  test('stage, confirm: listed as installed and off; consent switches it on and its board answers', async () => {
    const t = await makeHost();
    const s = await t.req('POST', '/api/plugins/install', upload(pkgZip()));
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const st = s.body;
    assert.ok(st.token.length >= 20);
    assert.ok(st.expiresAt > Date.now());
    assert.deepEqual({ ...st, token: 0, expiresAt: 0, size: 0 }, {
      token: 0, expiresAt: 0, size: 0, id: 'hello', name: 'Hello', version: '1.0.0', description: 'A test plugin', icon: 'puzzle',
      capabilities: ['storage'], oauth: null, requires: { hermesPlugins: [] }, tabs: [{ id: 'hello', label: 'Hello' }], settings: 2,
      source: { kind: 'zip', name: 'hello.zip' }, files: 4, existing: null,
    });
    assert.ok(st.size > 100);
    // Staged, not installed, not listed.
    assert.deepEqual(stagingEntries(t.pkg), [st.token]);
    assert.ok(fs.existsSync(path.join(t.pkg, '.staging', st.token, 'assets', 'logo.txt')));
    assert.ok(!(await t.req('GET', '/api/plugins')).body.plugins.some((p) => p.id === 'hello'));

    const c = await t.req('POST', '/api/plugins/install/confirm', { token: st.token });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    const p = c.body.plugin;
    assert.equal(p.id, 'hello');
    assert.equal(p.source, 'installed');
    assert.equal(p.enabled, false);
    assert.equal(p.state, 'off');
    assert.deepEqual(p.granted, []);
    assert.equal(p.installed.kind, 'zip');
    assert.equal(p.installed.from, 'hello.zip');
    assert.ok(p.installed.at > 0);
    assert.deepEqual(stagingEntries(t.pkg), []);
    // The token is used up.
    assert.equal((await t.req('POST', '/api/plugins/install/confirm', { token: st.token })).status, 404);

    const list = (await t.req('GET', '/api/plugins')).body.plugins;
    assert.equal(list.find((x) => x.id === 'hello').source, 'installed');
    assert.equal(list.find((x) => x.id === 'example').source, 'bundled');
    assert.equal(list.find((x) => x.id === 'example').installed, null);

    assert.equal((await t.req('PUT', '/api/plugins/hello', { enabled: true })).status, 409);
    const on = await enableHello(t);
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal(on.body.state, 'ok');
    const b = await t.req('GET', '/api/plugins/hello/tabs/hello');
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(b.body.cards[0].title, 'v1');
    // Its storage is in plugins/<id>/, its code in plugin-packages/<id>/<hash>/.
    assert.ok(fs.existsSync(path.join(t.dataDir, 'plugins', 'hello', 'started.json')));
    const rec = JSON.parse(fs.readFileSync(path.join(t.pkg, 'installed.json'), 'utf8')).hello;
    assert.match(rec.dir, /^hello\/[0-9a-f]{16}$/);
    assert.equal(rec.version, '1.0.0');
    assert.equal(rec.kind, 'zip');
    assert.equal(fs.statSync(path.join(t.pkg, 'installed.json')).mode & 0o777, 0o600);
    assert.ok(fs.existsSync(path.join(t.pkg, rec.dir, 'server.mjs')));
  });

  test('the api.mjs shim re-exports the real module (same classes)', async () => {
    const t = await makeHost();
    const shim = await import(pathToFileURL(path.join(t.pkg, 'src', 'plugins', 'api.mjs')).href);
    assert.equal(shim.PluginError, PluginError);
  });

  test('plugin.json in a single top-level folder (GitHub zipball) is found', async () => {
    const t = await makeHost();
    const s = await t.req('POST', '/api/plugins/install', upload(pkgZip({ prefix: 'acme-hello-0123abc/', extra: [{ name: '__MACOSX/._x', data: 'x' }] })));
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.id, 'hello');
    assert.equal(s.body.files, 4);
    assert.ok(fs.existsSync(path.join(t.pkg, '.staging', s.body.token, 'plugin.json')));
    const c = await t.req('POST', '/api/plugins/install/confirm', { token: s.body.token });
    assert.equal(c.status, 200);
  });

  test('broken archives and bodies are refused with 400', async () => {
    const t = await makeHost();
    const good = pkgZip();
    for (const [what, body] of [
      ['garbage', upload(Buffer.from('this is not a zip file at all, just some text bytes'))],
      ['truncated', upload(good.subarray(0, good.length - 10))],
      ['cut in half', upload(good.subarray(0, good.length >> 1))],
      ['empty', upload(Buffer.alloc(0))],
      ['not base64', { file: { name: 'x.zip', data: '%%%not base64%%%' } }],
      ['neither file nor url', {}],
      ['no plugin.json', upload(makeZip([{ name: 'server.mjs', data: SERVER }]))],
      ['two top folders', upload(makeZip([{ name: 'a/plugin.json', data: '{}' }, { name: 'b/server.mjs', data: '' }]))],
      ['plugin.json not JSON', upload(makeZip([{ name: 'plugin.json', data: '{nope' }, { name: 'server.mjs', data: SERVER }]))],
      ['no server.mjs', upload(makeZip([{ name: 'plugin.json', data: JSON.stringify(manifest()) }]))],
      ['.mjs in a subfolder', upload(pkgZip({ extra: [{ name: 'lib/x.mjs', data: 'export const x = 1;' }] }))],
      ['unknown compression', upload(makeZip([{ name: 'plugin.json', data: '{}', store: true, method: 12 }]))],
      ['encrypted', upload(makeZip([{ name: 'plugin.json', data: '{}', flags: 1 }]))],
      ['bad CRC', (() => { const z = pkgZip(); const bad = Buffer.from(z); bad.writeUInt32LE(0, bad.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 16); return upload(bad); })()],
    ]) {
      const r = await t.req('POST', '/api/plugins/install', body);
      assert.equal(r.status, 400, `${what}: ${JSON.stringify(r.body)}`);
      assert.ok(r.body.error, what);
    }
    assert.deepEqual(stagingEntries(t.pkg), []);
  });

  test('Zip-Slip names, symlinks and NUL are refused; nothing is written', async () => {
    const t = await makeHost();
    for (const [name, re, extra] of [
      ['../evil.mjs', /"\.\."/],
      ['x/../../evil.mjs', /"\.\."/],
      ['/tmp/evil.mjs', /absolute/],
      ['x\\..\\evil.mjs', /backslash/],
      ['C:/evil.mjs', /drive/],
      ['evil\0.mjs', /NUL/],
      ['link', /symlink/, { mode: 0o120777, data: '../../../etc/passwd' }],
    ]) {
      const r = await t.req('POST', '/api/plugins/install', upload(pkgZip({ extra: [{ name, data: 'export default 1;', ...(extra || {}) }] })));
      assert.equal(r.status, 400, `${name}: ${JSON.stringify(r.body)}`);
      assert.match(r.body.error, re, name);
    }
    assert.deepEqual(stagingEntries(t.pkg), []);
    assert.ok(!fs.existsSync(path.join(t.pkg, 'evil.mjs')));
    assert.ok(!fs.existsSync(path.join(t.dataDir, 'evil.mjs')));
    assert.ok(!fs.existsSync(path.join(path.dirname(t.dataDir), 'evil.mjs')));
  });

  test('limits: packed size, unpacked size, entries (413); a bomb inflating past its declared size (400)', async () => {
    const z = pkgZip();
    const small = await makeHost({ limits: { zipBytes: z.length - 1 } });
    assert.equal((await small.req('POST', '/api/plugins/install', upload(z))).status, 413);
    const unpacked = await makeHost({ limits: { unpackedBytes: 100 } });
    const u = await unpacked.req('POST', '/api/plugins/install', upload(z));
    assert.equal(u.status, 413);
    assert.match(u.body.error, /unpacks to more than/);
    const entries = await makeHost({ limits: { entries: 3 } });
    assert.equal((await entries.req('POST', '/api/plugins/install', upload(z))).status, 413);
    const t = await makeHost();
    const bomb = pkgZip({ extra: [{ name: 'assets/big.txt', data: 'a'.repeat(200_000), declaredSize: 100 }] });
    const r = await t.req('POST', '/api/plugins/install', upload(bomb));
    assert.equal(r.status, 400);
    assert.match(r.body.error, /declared size/);
    assert.deepEqual(stagingEntries(t.pkg), []);
  });

  test('ids: invalid, reserved and bundled ones are refused', async () => {
    const t = await makeHost();
    const bad = await t.req('POST', '/api/plugins/install', upload(pkgZip({ m: { id: 'Bad_Id' } })));
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /invalid manifest: id must match/);
    const src = await t.req('POST', '/api/plugins/install', upload(pkgZip({ m: { id: 'src' } })));
    assert.equal(src.status, 400);
    assert.match(src.body.error, /reserved/);
    const bundled = await t.req('POST', '/api/plugins/install', upload(pkgZip({ m: { id: 'example' } })));
    assert.equal(bundled.status, 409);
    assert.match(bundled.body.error, /bundled plugin has the id example/);
    assert.equal((await t.req('POST', '/api/plugins/install', upload(pkgZip({ m: { dev: true } })))).status, 400);
    const version = await t.req('POST', '/api/plugins/install', upload(pkgZip({ m: { version: 'one' } })));
    assert.equal(version.status, 400);
    const api = await t.req('POST', '/api/plugins/install', upload(pkgZip({ m: { apiVersion: 2 } })));
    assert.equal(api.status, 400);
    assert.match(api.body.error, /apiVersion/);
  });

  test('modules that break the lint rules are refused before anything is written', async () => {
    const t = await makeHost();
    for (const [src, re] of [
      [`${SERVER}\nconst k = process.env.HOME;\n`, /server\.mjs: uses process/],
      [`${SERVER}\nawait fetch('https://example.com');\n`, /server\.mjs: uses fetch/],
      [`import fs from 'node:fs';\n${SERVER}`, /server\.mjs: imports node:fs/],
      [SERVER.replace('../../src/plugins/api.mjs', '../../../src/plugins/api.mjs'), /imports \.\.\/\.\.\/\.\.\/src/],
    ]) {
      const r = await t.req('POST', '/api/plugins/install', upload(pkgZip({ server: src })));
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.match(r.body.error, re);
    }
    assert.deepEqual(stagingEntries(t.pkg), []);
  });

  test('a staged package expires after 10 minutes', async () => {
    let now = 1_000_000;
    const t = await makeHost({ now: () => now });
    const s = await t.req('POST', '/api/plugins/install', upload(pkgZip()));
    assert.equal(s.body.expiresAt, now + 10 * 60 * 1000);
    now += 10 * 60 * 1000 + 1;
    const c = await t.req('POST', '/api/plugins/install/confirm', { token: s.body.token });
    assert.equal(c.status, 404);
    assert.deepEqual(stagingEntries(t.pkg), []);
  });

  test('stale staging folders are removed when the host starts', async () => {
    const dataDir = tmpData();
    fs.mkdirSync(path.join(dataDir, 'plugin-packages', '.staging', 'old-token'), { recursive: true });
    const t = await makeHost({ dataDir });
    assert.deepEqual(stagingEntries(t.pkg), []);
  });

  test('a plugin that fails to import is registered with its error and can be removed', async () => {
    const t = await makeHost();
    const r = await t.req('POST', '/api/plugins/install', upload(pkgZip({ server: `${SERVER}\nthrow new Error('kaputt');\n` })));
    assert.equal(r.status, 200);
    const c = await t.req('POST', '/api/plugins/install/confirm', { token: r.body.token });
    assert.equal(c.status, 200);
    assert.match(t.h.core.get('hello').loadError, /kaputt/);
    const on = await enableHello(t);
    assert.equal(on.status, 409);
    assert.match(on.body.error, /could not be loaded/);
    const logs = (await t.req('GET', '/api/plugins/hello/logs')).body.logs;
    assert.ok(logs.some((l) => l.level === 'error' && /kaputt/.test(l.message)));
    assert.equal((await t.req('DELETE', '/api/plugins/hello')).status, 200);
  });
});

describe('install from a URL', () => {
  const zipResponse = (buf) => () => new Response(buf, { status: 200, headers: { 'content-type': 'application/zip' } });
  function fakeFetch(routes) {
    const calls = [];
    const fn = async (url) => {
      calls.push(url);
      const r = routes[url];
      if (!r) return new Response('not found', { status: 404, statusText: 'Not Found' });
      return r();
    };
    return { fn, calls };
  }

  test('only https; network errors and bad statuses are 502; an oversized stream is 413', async () => {
    const t = await makeHost({ fetch: async () => { throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND example.invalid') }); } });
    const http = await t.req('POST', '/api/plugins/install', { url: 'http://example.com/p.zip' });
    assert.equal(http.status, 400);
    assert.match(http.body.error, /only https/);
    assert.equal((await t.req('POST', '/api/plugins/install', { url: 'file:///etc/passwd' })).status, 400);
    assert.equal((await t.req('POST', '/api/plugins/install', { url: 'not a url' })).status, 400);
    const down = await t.req('POST', '/api/plugins/install', { url: 'https://example.invalid/p.zip' });
    assert.equal(down.status, 502);
    assert.match(down.body.error, /^download failed: .*ENOTFOUND/);

    const missing = await makeHost({ fetch: fakeFetch({}).fn });
    const r404 = await missing.req('POST', '/api/plugins/install', { url: 'https://example.com/p.zip' });
    assert.equal(r404.status, 502);
    assert.equal(r404.body.error, 'download failed: HTTP 404 Not Found');

    const endless = () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024)); } }));
    const big = await makeHost({ fetch: async () => endless(), limits: { zipBytes: 8 * 1024 } });
    const r413 = await big.req('POST', '/api/plugins/install', { url: 'https://example.com/p.zip' });
    assert.equal(r413.status, 413);
    assert.match(r413.body.error, /larger than/);

    const redirected = await makeHost({ fetch: async () => ({ ok: true, status: 200, url: 'http://example.com/p.zip', headers: new Headers(), body: null }) });
    const rr = await redirected.req('POST', '/api/plugins/install', { url: 'https://example.com/p.zip' });
    assert.equal(rr.status, 502);
    assert.match(rr.body.error, /not https/);

    const notZip = await makeHost({ fetch: async () => new Response('<html>hi</html>') });
    assert.equal((await notZip.req('POST', '/api/plugins/install', { url: 'https://example.com/page' })).status, 400);
  });

  test('a plain https ZIP URL is staged with its source', async () => {
    const f = fakeFetch({ 'https://example.com/hello.zip': zipResponse(pkgZip()) });
    const t = await makeHost({ fetch: f.fn });
    const r = await t.req('POST', '/api/plugins/install', { url: 'https://example.com/hello.zip' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.source, { kind: 'url', url: 'https://example.com/hello.zip', resolved: 'https://example.com/hello.zip' });
    const c = await t.req('POST', '/api/plugins/install/confirm', { token: r.body.token });
    assert.deepEqual({ ...c.body.plugin.installed, at: 0 }, { from: 'https://example.com/hello.zip', kind: 'url', at: 0 });
  });

  test('GitHub repository, tree, release with a .zip asset, release without one', async () => {
    const zip = pkgZip({ prefix: 'acme-hello-abc123/' });
    const api = 'https://api.github.com/repos/acme/hello';
    const f = fakeFetch({
      [`${api}/zipball`]: zipResponse(zip),
      [`${api}/zipball/feature/x`]: zipResponse(zip),
      [`${api}/releases/tags/v1.0.0`]: () => Response.json({ zipball_url: `${api}/zipball/v1.0.0`, assets: [{ name: 'notes.txt', browser_download_url: 'https://example.com/notes.txt' }, { name: 'hello-1.0.0.zip', browser_download_url: 'https://github.com/acme/hello/releases/download/v1.0.0/hello-1.0.0.zip' }] }),
      'https://github.com/acme/hello/releases/download/v1.0.0/hello-1.0.0.zip': zipResponse(pkgZip()),
      [`${api}/releases/latest`]: () => Response.json({ zipball_url: `${api}/zipball/v2.0.0`, assets: [] }),
      [`${api}/zipball/v2.0.0`]: zipResponse(zip),
    });
    const t = await makeHost({ fetch: f.fn });
    const cases = [
      ['https://github.com/acme/hello', [`${api}/zipball`]],
      ['https://github.com/acme/hello.git', [`${api}/zipball`]],
      ['https://github.com/acme/hello/tree/feature/x', [`${api}/zipball/feature/x`]],
      ['https://github.com/acme/hello/releases/tag/v1.0.0', [`${api}/releases/tags/v1.0.0`, 'https://github.com/acme/hello/releases/download/v1.0.0/hello-1.0.0.zip']],
      ['https://github.com/acme/hello/releases/latest', [`${api}/releases/latest`, `${api}/zipball/v2.0.0`]],
    ];
    for (const [url, expected] of cases) {
      f.calls.length = 0;
      const r = await t.req('POST', '/api/plugins/install', { url });
      assert.equal(r.status, 200, `${url}: ${JSON.stringify(r.body)}`);
      assert.deepEqual(f.calls, expected, url);
      assert.equal(r.body.source.url, url);
      assert.equal(r.body.source.resolved, expected.at(-1));
      assert.equal(r.body.id, 'hello');
    }
    assert.deepEqual(resolvePackageUrl('https://github.com/acme/hello/blob/main/x.zip'), { zip: 'https://github.com/acme/hello/blob/main/x.zip' });
  });
});

describe('update, remove, reload, logs, restart', () => {
  test('update: refused without replace (409 with existing), with replace the new code runs and stays on', async () => {
    const t = await makeHost();
    await installHello(t);
    assert.equal((await enableHello(t)).body.state, 'ok');
    const s = await t.req('POST', '/api/plugins/install', upload(pkgZip({ title: 'v2', m: { version: '2.0.0' } })));
    assert.equal(s.status, 200);
    assert.deepEqual(s.body.existing, { version: '1.0.0', enabled: true });
    const no = await t.req('POST', '/api/plugins/install/confirm', { token: s.body.token });
    assert.equal(no.status, 409);
    assert.deepEqual(no.body.existing, { version: '1.0.0', enabled: true });
    assert.match(no.body.error, /already installed/);
    const yes = await t.req('POST', '/api/plugins/install/confirm', { token: s.body.token, replace: true });
    assert.equal(yes.status, 200, JSON.stringify(yes.body));
    assert.equal(yes.body.plugin.version, '2.0.0');
    assert.equal(yes.body.plugin.enabled, true);
    assert.equal(yes.body.plugin.state, 'ok');
    assert.equal((await t.req('GET', '/api/plugins/hello/tabs/hello')).body.cards[0].title, 'v2');
    assert.equal(fs.readdirSync(path.join(t.pkg, 'hello')).length, 1);
    // A version asking for more waits for consent.
    const s3 = await t.req('POST', '/api/plugins/install', upload(pkgZip({ title: 'v3', m: { version: '3.0.0', capabilities: ['storage', 'inbox'] } })));
    const v3 = await t.req('POST', '/api/plugins/install/confirm', { token: s3.body.token, replace: true });
    assert.equal(v3.body.plugin.state, 'consent');
    assert.equal(v3.body.plugin.enabled, true);
    assert.ok(t.lines.some((l) => l === 'info hello: updated v1.0.0 → v2.0.0 from hello.zip by tester'));
  });

  test('remove: an installed plugin goes with its code, bookkeeping, config, secrets and storage', async () => {
    const t = await makeHost();
    await installHello(t);
    await enableHello(t);
    assert.equal((await t.req('PUT', '/api/plugins/hello', { secrets: { token: 'abc' }, settings: { name: 'x' } })).status, 200);
    assert.ok(JSON.parse(fs.readFileSync(path.join(t.dataDir, 'plugins', 'secrets.json'), 'utf8')).hello);
    assert.ok(fs.existsSync(path.join(t.dataDir, 'plugins', 'hello')));
    const r = await t.req('DELETE', '/api/plugins/hello');
    assert.deepEqual(r, { status: 200, body: { ok: true } });
    assert.ok(!(await t.req('GET', '/api/plugins')).body.plugins.some((p) => p.id === 'hello'));
    assert.equal((await t.req('GET', '/api/plugins/hello/tabs/hello')).status, 404);
    assert.ok(!fs.existsSync(path.join(t.pkg, 'hello')));
    assert.ok(!fs.existsSync(path.join(t.dataDir, 'plugins', 'hello')));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.pkg, 'installed.json'), 'utf8')), {});
    assert.equal(JSON.parse(fs.readFileSync(path.join(t.dataDir, 'plugins', 'secrets.json'), 'utf8')).hello, undefined);
    assert.equal(JSON.parse(fs.readFileSync(path.join(t.dataDir, 'plugins', 'config.json'), 'utf8')).plugins.hello, undefined);
    assert.ok(t.lines.includes('info hello: removed v1.0.0 by tester'));
    // A reinstall starts off again.
    const again = await installHello(t);
    assert.equal(again.plugin.enabled, false);
    assert.deepEqual(again.plugin.granted, []);
    // Bundled ones can only be switched off; unknown ones are 404.
    const b = await t.req('DELETE', '/api/plugins/example');
    assert.equal(b.status, 409);
    assert.equal(b.body.error, 'bundled plugins can only be switched off');
    assert.equal((await t.req('DELETE', '/api/plugins/nope')).status, 404);
    assert.equal((await t.req('DELETE', '/api/plugins/..%2F..')).status, 404);
  });

  test('reload re-imports an installed and a bundled plugin', async () => {
    const t = await makeHost();
    await installHello(t);
    await enableHello(t);
    const r = await t.req('POST', '/api/plugins/hello/reload', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.state, 'ok');
    assert.equal((await t.req('GET', '/api/plugins/hello/tabs/hello')).body.cards[0].title, 'v1');
    const ex = await t.req('POST', '/api/plugins/example/reload', {});
    assert.equal(ex.status, 200);
    assert.equal(ex.body.source, 'bundled');
    assert.equal(ex.body.state, 'off');
    assert.equal((await t.req('POST', '/api/plugins/nope/reload', {})).status, 404);
    const logs = (await t.req('GET', '/api/plugins/hello/logs')).body.logs;
    assert.ok(logs.some((l) => l.message === 'reloaded by tester'));
    assert.equal(logs.filter((l) => l.message === 'hello started').length, 2);
  });

  test('logs: install line, the plugin\'s own lines, newest last', async () => {
    const t = await makeHost();
    await installHello(t);
    await enableHello(t);
    const r = await t.req('GET', '/api/plugins/hello/logs');
    assert.equal(r.status, 200);
    const msgs = r.body.logs.map((l) => l.message);
    assert.equal(msgs[0], 'installed v1.0.0 from hello.zip by tester');
    assert.ok(msgs.includes('hello started'));
    assert.ok(msgs.some((m) => /settings updated by tester \(enabled: true\)/.test(m)));
    for (const l of r.body.logs) {
      assert.ok(['info', 'warn', 'error'].includes(l.level));
      assert.equal(typeof l.at, 'number');
    }
    assert.equal((await t.req('GET', '/api/plugins/nope/logs')).status, 404);
  });

  test('installed plugins survive a restart of the host', async () => {
    const a = await makeHost();
    await installHello(a);
    await enableHello(a);
    await a.h.stopAll();
    const b = await makeHost({ dataDir: a.dataDir });
    const p = (await b.req('GET', '/api/plugins')).body.plugins.find((x) => x.id === 'hello');
    assert.ok(p);
    assert.equal(p.source, 'installed');
    assert.equal(p.enabled, true);
    assert.equal(p.state, 'ok');
    assert.equal((await b.req('GET', '/api/plugins/hello/tabs/hello')).body.cards[0].title, 'v1');
  });
});

describe('install over HTTP', () => {
  const TOKEN = 'test-board-token-0123456789';
  const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };

  test('the install route takes bodies above 1 MB and answers 400 for a non-ZIP; plugins off answers 404', async () => {
    const srv = await startServer({ HERMES_UI_TOKEN: TOKEN });
    try {
      const data = Buffer.alloc(2 * 1024 * 1024, 7).toString('base64');
      const r = await fetch(`${srv.base}/api/plugins/install`, { method: 'POST', headers: auth, body: JSON.stringify({ file: { name: 'x.zip', data } }) });
      assert.equal(r.status, 400);
      assert.match((await r.json()).error, /not a ZIP/);
      assert.equal((await fetch(`${srv.base}/api/plugins/install`, { method: 'POST', body: '{}' })).status, 401);
      assert.equal((await fetch(`${srv.base}/api/plugins/example`, { method: 'DELETE', headers: auth })).status, 409);
    } finally { await srv.stop(); }
    const off = await startServer({ HERMES_UI_TOKEN: TOKEN, HERMES_UI_PLUGINS: 'off' });
    try {
      assert.equal((await fetch(`${off.base}/api/plugins/install`, { method: 'POST', headers: auth, body: '{"url":"https://example.com/x.zip"}' })).status, 404);
      assert.equal((await fetch(`${off.base}/api/plugins/hello`, { method: 'DELETE', headers: auth })).status, 404);
    } finally { await off.stop(); }
  });
});
