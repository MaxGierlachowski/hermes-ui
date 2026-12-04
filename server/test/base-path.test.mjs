// HERMES_UI_BASE_PATH=/hermes: agentbox's Caddy strips the prefix (handle_path /hermes/*), but everything
// the browser loads or calls must stay below /hermes/. The web build (app/dist-web) carries a placeholder
// base that the server replaces in index.html and the bundles, and index.html gets <base href="/hermes/">
// and the page config, so the same build works at / and below any prefix.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './helpers/server.mjs';
import { BASE_PLACEHOLDER, renderIndex, withBasePath } from '../src/page.mjs';
import { normalizeBasePath } from '../src/config.mjs';

const SECRET = 'test-proxy-secret-0123456789abcdef';
const auth = { 'X-Agentbox-User': 'owner', 'X-Agentbox-Proxy-Secret': SECRET };
let srv;

before(async () => {
  srv = await startServer({ HERMES_UI_AUTH: 'proxy', HERMES_UI_PROXY_SECRET: SECRET, HERMES_UI_BASE_PATH: '/hermes/', HERMES_UI_PAIRING_URL: '/devices?pair=1' });
});
after(() => srv?.stop());

const pageConfig = (html) => JSON.parse(html.match(/<meta name="hermes-ui-config" content="([^"]*)">/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));

test('normalizeBasePath', () => {
  assert.equal(normalizeBasePath(''), '');
  assert.equal(normalizeBasePath('/'), '');
  assert.equal(normalizeBasePath('/hermes'), '/hermes');
  assert.equal(normalizeBasePath('/hermes/'), '/hermes');
  assert.equal(normalizeBasePath('hermes'), '/hermes');
  assert.equal(normalizeBasePath('/apps/hermes-ui'), '/apps/hermes-ui');
  for (const bad of ['/../etc', '/a b', '/a?b', '//evil.example', '/a/./b', '/"><script>']) assert.throws(() => normalizeBasePath(bad), /HERMES_UI_BASE_PATH/, bad);
});

test('renderIndex injects <base> and the page config once, escaped', () => {
  const html = '<!doctype html><html><head><base href="/old/"><title>x</title></head></html>';
  const out = renderIndex(html, { basePath: '/hermes', auth: 'proxy', pairingUrl: '/devices?pair=1&x="y"' });
  assert.equal(out.match(/<base /g).length, 1);
  assert.match(out, /<base href="\/hermes\/">/);
  assert.deepEqual(pageConfig(out), { base: '/hermes', auth: 'proxy', pairingUrl: '/devices?pair=1&x="y"' });
  assert.doesNotMatch(out, /x="y"/);
  // Standalone: base "/", no pairing URL leaks into token mode.
  const plain = renderIndex(html, { basePath: '', auth: 'token', pairingUrl: '/devices' });
  assert.match(plain, /<base href="\/">/);
  assert.deepEqual(pageConfig(plain), { base: '', auth: 'token', pairingUrl: null });
});

test('renderIndex / withBasePath replace the build placeholder', () => {
  const html = `<!doctype html><html><head><base href="${BASE_PLACEHOLDER}/" /></head><body><script src="${BASE_PLACEHOLDER}/_expo/static/js/web/entry-x.js"></script></body></html>`;
  const out = renderIndex(html, { basePath: '/hermes' });
  assert.equal(out.match(/<base /g).length, 1);
  assert.match(out, /src="\/hermes\/_expo\/static\/js\/web\/entry-x.js"/);
  assert.match(renderIndex(html, { basePath: '' }), /src="\/_expo\/static\/js\/web\/entry-x.js"/);
  assert.doesNotMatch(out, /__hermes_ui_base__/);
  assert.equal(withBasePath(`function b(t,n="${BASE_PLACEHOLDER}"){}`, ''), 'function b(t,n=""){}');
  assert.equal(withBasePath(`{uri:"${BASE_PLACEHOLDER}/assets/a.png"}`, '/x/y'), '{uri:"/x/y/assets/a.png"}');
});

test('index.html: same document with the prefix stripped (Caddy handle_path) and kept', async () => {
  for (const p of ['/', '/hermes/', '/index.html', '/hermes/index.html', '/some/deep/route', '/hermes/some/deep/route']) {
    const res = await fetch(srv.base + p);
    assert.equal(res.status, 200, p);
    const html = await res.text();
    assert.match(html, /<base href="\/hermes\/">/, p);
    assert.deepEqual(pageConfig(html), { base: '/hermes', auth: 'proxy', pairingUrl: '/devices?pair=1' }, p);
    // Every absolute URL of the build carries the prefix; relative ones resolve below it through <base>.
    assert.doesNotMatch(html, /(src|href)="\/(?!hermes\/)/, p);
    assert.doesNotMatch(html, /__hermes_ui_base__/, p);
    assert.match(html, /src="\/hermes\/_expo\/static\/js\/web\/entry-test.js"/, p);
  }
});

test('/hermes without a slash redirects to /hermes/', async () => {
  const res = await fetch(`${srv.base}/hermes?compose=hi`, { redirect: 'manual' });
  assert.equal(res.status, 308);
  assert.equal(res.headers.get('location'), '/hermes/?compose=hi');
});

test('bundle, assets, service worker and manifest with and without the prefix', async () => {
  for (const f of ['_expo/static/js/web/entry-test.js', 'assets/logo.abc.png', 'sw.js', 'manifest.webmanifest']) {
    for (const p of [`/${f}`, `/hermes/${f}`]) assert.equal((await fetch(srv.base + p)).status, 200, p);
  }
  const res = await fetch(`${srv.base}/hermes/_expo/static/js/web/entry-test.js`);
  assert.match(res.headers.get('cache-control'), /immutable/);
  assert.match(res.headers.get('content-type'), /javascript/);
  // The router's base URL and asset paths in the bundle are the prefix.
  assert.equal(await res.text(), 'var baseUrl="/hermes";var logo={uri:"/hermes/assets/logo.abc.png"};\n');
  assert.match((await fetch(`${srv.base}/hermes/sw.js`)).headers.get('cache-control'), /no-cache/);
});

test('a missing file of the build is a 404, not index.html', async () => {
  for (const p of ['/hermes/_expo/static/js/web/entry-old.js', '/hermes/assets/gone.png', '/hermes/vendor/x.mjs', '/hermes/old.css']) {
    const res = await fetch(srv.base + p);
    assert.equal(res.status, 404, p);
    assert.doesNotMatch(res.headers.get('content-type'), /text\/html/, p);
  }
});

test('API and event stream answer below the prefix', async () => {
  for (const p of ['/api/sessions', '/hermes/api/sessions']) {
    const res = await fetch(srv.base + p, { headers: auth });
    assert.equal(res.status, 200, p);
    assert.ok(Array.isArray((await res.json()).sessions));
  }
  assert.equal((await fetch(`${srv.base}/hermes/api/sessions`)).status, 401);
  const ac = new AbortController();
  const res = await fetch(`${srv.base}/hermes/api/events`, { headers: auth, signal: ac.signal });
  assert.equal(res.status, 200);
  // The stream opens with the retry hint and the hello (boot id), then the initial gateway state.
  const reader = res.body.getReader();
  let text = '';
  while (!text.includes('event: gateway\n')) text += Buffer.from((await reader.read()).value).toString();
  assert.match(text, /^retry: \d+\nevent: hello\ndata: \{"bootId":"[0-9a-f-]{36}"/);
  assert.match(text, /\n\nevent: gateway\ndata: \{"connected":false\}/);
  ac.abort();
  // Health names the same backend process (and the served UI build, none in this fixture).
  const health = await (await fetch(`${srv.base}/hermes/api/health`, { headers: auth })).json();
  assert.equal(health.bootId, text.match(/"bootId":"([0-9a-f-]{36})"/)[1]);
  assert.equal(health.build, null);
});

test('standalone (no base path): served at / with <base href="/">', async () => {
  const plain = await startServer({ HERMES_UI_TOKEN: 'test-board-token-0123456789' });
  try {
    const html = await (await fetch(`${plain.base}/`)).text();
    assert.match(html, /<base href="\/">/);
    assert.match(html, /src="\/_expo\/static\/js\/web\/entry-test.js"/);
    assert.deepEqual(pageConfig(html), { base: '', auth: 'token', pairingUrl: null });
    assert.equal(await (await fetch(`${plain.base}/_expo/static/js/web/entry-test.js`)).text(), 'var baseUrl="";var logo={uri:"/assets/logo.abc.png"};\n');
    // Without a base path, /hermes/… is just an unknown client route (index.html), not the API.
    const res = await fetch(`${plain.base}/hermes/api/sessions`, { headers: { Authorization: 'Bearer test-board-token-0123456789' } });
    assert.match(res.headers.get('content-type'), /text\/html/);
  } finally { await plain.stop(); }
});

const realDist = path.resolve(fileURLToPath(import.meta.url), '../../../app/dist-web');
test('the real build: placeholder base, relative PWA files (if built)', { skip: !fs.existsSync(path.join(realDist, 'index.html')) }, () => {
  const html = fs.readFileSync(path.join(realDist, 'index.html'), 'utf8');
  // Absolute URLs only below the placeholder (replaced when served); the rest relative to <base>.
  assert.doesNotMatch(html, new RegExp(`(src|href)="/(?!${BASE_PLACEHOLDER.slice(1)}/)`));
  assert.match(html, new RegExp(`<base href="${BASE_PLACEHOLDER}/"`));
  assert.match(html, /<link rel="manifest" href="manifest.webmanifest" crossorigin="use-credentials"/);
  const manifest = JSON.parse(fs.readFileSync(path.join(realDist, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.ok(fs.existsSync(path.join(realDist, 'sw.js')));
});
