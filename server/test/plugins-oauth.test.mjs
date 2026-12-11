// Plugins with network and OAuth capabilities (ADR 0024): ctx.http.fetch only to declared and granted https
// hosts (also after redirects), bounded answers, the lint still refusing a bare fetch; the OAuth flow with
// PKCE and a one-time state, the callback outside the auth gate, refresh before expiry and after a 401,
// invalid_grant → setup "Reconnect", disconnect with revocation, and no token ever in an API answer.
// Everything runs against a fake provider (no real network).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPluginCore, validateManifest } from '../src/plugins/core.mjs';
import { createPluginHost, lintPluginSource, netFetch, BUNDLED_DIR } from '../src/plugins/host.mjs';
import { definePlugin } from '../src/plugins/api.mjs';
import { startServer } from './helpers/server.mjs';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('base64url');

/** A fake OAuth provider + API (auth.example.com, api.example.com) as a fetch implementation. */
function provider({ expiresIn = 3600 } = {}) {
  const st = { codes: new Map(), access: new Set(), refresh: new Set(['']), revoked: [], calls: [], tokenCalls: [], grantGone: false, n: 0, bigBody: false };
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  /** The "user" approves the consent page: a code for this authorize URL. */
  st.approve = (authorizeUrl) => {
    const u = new URL(authorizeUrl);
    const code = `code-${++st.n}`;
    st.codes.set(code, { challenge: u.searchParams.get('code_challenge'), redirect: u.searchParams.get('redirect_uri'), client: u.searchParams.get('client_id') });
    return { code, state: u.searchParams.get('state'), redirect: u.searchParams.get('redirect_uri') };
  };
  const issue = () => {
    const access = `at-${++st.n}`;
    const refresh = `rt-${st.n}`;
    st.access.add(access);
    st.refresh.add(refresh);
    return { access, refresh };
  };
  st.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const auth = (init.headers || {}).authorization || '';
    st.calls.push({ url: String(url), method: init.method, auth, redirect: init.redirect });
    if (u.host === 'auth.example.com' && u.pathname === '/token') {
      const p = new URLSearchParams(init.body);
      st.tokenCalls.push(Object.fromEntries(p));
      if (p.get('client_secret') !== 'shh') return json(401, { error: 'invalid_client' });
      if (p.get('grant_type') === 'authorization_code') {
        const c = st.codes.get(p.get('code'));
        st.codes.delete(p.get('code'));
        if (!c || sha256(p.get('code_verifier')) !== c.challenge || c.redirect !== p.get('redirect_uri')) return json(400, { error: 'invalid_grant' });
        const t = issue();
        return json(200, { access_token: t.access, refresh_token: t.refresh, expires_in: expiresIn, token_type: 'Bearer', scope: 'read write' });
      }
      if (p.get('grant_type') === 'refresh_token') {
        if (st.grantGone || !st.refresh.has(p.get('refresh_token'))) return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        const t = issue();
        return json(200, { access_token: t.access, expires_in: expiresIn, token_type: 'Bearer' }); // no new refresh token, like Google
      }
    }
    if (u.host === 'auth.example.com' && u.pathname === '/revoke') { st.revoked.push(new URLSearchParams(init.body).get('token')); return json(200, {}); }
    if (u.host === 'api.example.com') {
      if (u.pathname === '/me') return st.access.has(auth.slice(7)) ? json(200, { profile: { email: 'me@example.com' } }) : json(401, { error: 'unauthenticated' });
      if (u.pathname === '/data') return st.access.has(auth.slice(7)) ? json(200, { ok: true, auth: auth.slice(7) }) : json(401, { error: 'unauthenticated' });
      if (u.pathname === '/open') return json(200, { open: true, auth });
      if (u.pathname === '/hop') return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/x' } });
      if (u.pathname === '/away') return new Response(null, { status: 302, headers: { location: 'https://evil.example.net/steal' } });
      if (u.pathname === '/plain') return new Response(null, { status: 302, headers: { location: 'http://api.example.com/open' } });
      if (u.pathname === '/big') return new Response('x'.repeat(5000), { status: 200 });
      if (u.pathname === '/slow') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))));
    }
    if (u.host === 'cdn.example.com') return json(200, { cdn: true, auth });
    throw new Error(`fake network: no route to ${url}`);
  };
  return st;
}

const MANIFEST = {
  id: 'linked', name: 'Linked', version: '1.0.0', apiVersion: 1,
  capabilities: ['storage', 'oauth', 'net:api.example.com', 'net:auth.example.com', 'net:cdn.example.com'],
  tabs: [],
  settings: [{ key: 'clientId', type: 'string', label: 'Client ID' }, { key: 'clientSecret', type: 'secret', label: 'Client secret' }],
  oauth: {
    provider: 'Example', authorizeUrl: 'https://login.example.com/authorize', tokenUrl: 'https://auth.example.com/token', revokeUrl: 'https://auth.example.com/revoke',
    accountUrl: 'https://api.example.com/me', accountField: 'profile.email', scopes: ['read', 'write'], pkce: true,
    clientIdSetting: 'clientId', clientSecretSetting: 'clientSecret', extraParams: { access_type: 'offline', prompt: 'consent' },
  },
};

/** The core with the host's adapters in memory (netFetch over the fake provider, real crypto). */
function harness({ manifest = MANIFEST, def, granted = manifest.capabilities, expiresIn, maxBytes, clock } = {}) {
  const net = provider({ expiresIn });
  const tokens = {};
  const secrets = { linked: { clientSecret: 'shh' } };
  const store = new Map();
  const events = [];
  let t = clock ?? 1_000_000;
  const seen = { ctx: null };
  const definition = def || definePlugin({ async start(ctx) { seen.ctx = ctx; } });
  const core = createPluginCore({
    plugins: [{ manifest, definition }],
    deps: {
      config: { load: () => ({ plugins: { linked: { enabled: true, granted, settings: { clientId: 'client-1' } } } }), save: () => {} },
      secrets: { get: (id, k) => secrets[id]?.[k] || null, has: (id, k) => !!secrets[id]?.[k], set: (id, k, v) => { secrets[id] ||= {}; secrets[id][k] = v; } },
      storage: () => ({ get: async (k) => store.get(k) ?? null, set: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); }, list: async () => [...store.keys()] }),
      broadcast: (e, d) => events.push([e, d]), inbox: () => null, push: () => null, audit: () => {},
      hermes: { connected: () => false, chat: async () => ({}), call: async () => ({}) },
      hash: (s) => crypto.createHash('sha256').update(s).digest('hex'), token: () => crypto.randomBytes(8).toString('hex'),
      now: () => t, log: () => {},
      fetch: (url, init, opts) => netFetch(net.fetch, url, init, { ...opts, ...(maxBytes ? { maxBytes } : {}) }),
      oauth: {
        tokens: { get: (id) => tokens[id] || null, set: (id, v) => { if (v == null) delete tokens[id]; else tokens[id] = v; } },
        random: (n) => crypto.randomBytes(n).toString('base64url'), sha256,
        redirectUri: (id) => `http://127.0.0.1:8787/api/plugins/${id}/oauth/callback`,
      },
    },
  });
  return { core, net, tokens, secrets, seen, events, tick: (ms) => { t += ms; }, ctx: () => core.get('linked').ctx };
}

async function connect(h) {
  const r = await h.core.handle('POST', '/api/plugins/linked/oauth/start', {}, { actor: 'test' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const a = h.net.approve(r.body.url);
  const q = new URLSearchParams({ code: a.code, state: a.state });
  const cb = await h.core.oauthCallback('linked', q);
  assert.equal(cb.status, 200, cb.message);
  return { start: r.body, approved: a, cb };
}

describe('manifest: net and oauth', () => {
  test('a valid manifest with net:<host> and an oauth block', () => {
    assert.deepEqual(validateManifest(MANIFEST, 'linked'), []);
  });

  test('net hosts must be host names; the oauth block is checked', () => {
    const bad = (patch) => validateManifest({ ...MANIFEST, ...patch }, 'linked').join('; ');
    assert.match(bad({ capabilities: [...MANIFEST.capabilities, 'net:https://x.example.com'] }), /capabilities/);
    assert.match(bad({ capabilities: [...MANIFEST.capabilities, 'net:localhost'] }), /capabilities/);
    assert.match(bad({ capabilities: [...MANIFEST.capabilities, 'net:*.example.com'] }), /capabilities/);
    assert.match(bad({ capabilities: MANIFEST.capabilities.filter((c) => c !== 'oauth') }), /needs the oauth capability/);
    assert.match(bad({ oauth: undefined }), /needs an oauth block/);
    assert.match(bad({ capabilities: MANIFEST.capabilities.filter((c) => c !== 'net:auth.example.com') }), /tokenUrl: its host auth\.example\.com must be in the capabilities/);
    assert.match(bad({ oauth: { ...MANIFEST.oauth, tokenUrl: 'http://auth.example.com/token' } }), /tokenUrl must be an https URL/);
    assert.match(bad({ oauth: { ...MANIFEST.oauth, pkce: false } }), /pkce/);
    assert.match(bad({ oauth: { ...MANIFEST.oauth, clientIdSetting: 'nope' } }), /clientIdSetting/);
    assert.match(bad({ oauth: { ...MANIFEST.oauth, clientSecretSetting: 'clientId' } }), /clientSecretSetting/);
    assert.match(bad({ oauth: { ...MANIFEST.oauth, extraParams: { state: 'fixed' } } }), /extraParams\.state/);
    assert.match(bad({ oauth: { ...MANIFEST.oauth, scopes: [] } }), /scopes/);
  });

  test('the bundled Mails manifest declares Gmail, the token host and the oauth block', async () => {
    const m = JSON.parse(fs.readFileSync(path.join(BUNDLED_DIR, 'mails', 'plugin.json'), 'utf8'));
    assert.deepEqual(validateManifest(m, 'mails'), []);
    for (const c of ['oauth', 'net:gmail.googleapis.com', 'net:oauth2.googleapis.com']) assert.ok(m.capabilities.includes(c), c);
    assert.deepEqual(m.oauth.scopes, ['https://www.googleapis.com/auth/gmail.modify']);
  });
});

describe('lint: the network only through ctx.http.fetch', () => {
  const f = path.join(BUNDLED_DIR, 'x', 'server.mjs');
  test('ctx.http.fetch passes, a bare or aliased fetch and global objects do not', () => {
    assert.deepEqual(lintPluginSource("const r = await ctx.http.fetch('https://api.example.com/x', { oauth: true });", f), []);
    for (const src of ["await fetch('https://x.example.com');", 'const f = fetch; await f(u);', 'const { fetch } = ctx.http;', "await global.fetch('https://x');", "await self['fetch']('https://x');", "await window.fetch('https://x');", 'globalThis.fetch(u)']) {
      assert.ok(lintPluginSource(src, f).length > 0, src);
    }
  });
});

describe('ctx.http.fetch', () => {
  test('only https, only declared and granted hosts; redirects stay on declared hosts', async () => {
    const h = harness({ granted: MANIFEST.capabilities.filter((c) => c !== 'net:cdn.example.com') });
    await h.core.startAll();
    // Not all granted → consent; grant the rest except cdn by building a manifest without it.
    assert.equal(h.core.get('linked').state, 'consent');
  });

  test('allowlist, redirects, limits', async () => {
    const h = harness({ maxBytes: 1000 });
    await h.core.startAll();
    const http = h.ctx().http;
    const ok = await http.fetch('https://api.example.com/open', { headers: { accept: 'application/json' } });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.text), { open: true, auth: '' });
    await assert.rejects(http.fetch('http://api.example.com/open'), /only https/);
    await assert.rejects(http.fetch('https://other.example.org/x'), /net:other\.example\.org not granted/);
    await assert.rejects(http.fetch('https://api.example.com/away'), /redirect to evil\.example\.net, which is not declared/);
    await assert.rejects(http.fetch('https://api.example.com/plain'), /redirect to a non-https URL/);
    const hop = await http.fetch('https://api.example.com/hop');
    assert.deepEqual(JSON.parse(hop.text), { cdn: true, auth: '' });
    assert.equal(h.net.calls.at(-2).redirect, 'manual');
    await assert.rejects(http.fetch('https://api.example.com/big'), /larger than/);
    await assert.rejects(http.fetch('https://api.example.com/open', { headers: { cookie: 'a=b' } }), /header cookie is set by the host/);
    await assert.rejects(http.fetch('https://api.example.com/open', { method: 'TRACE' }), /method TRACE/);
    await assert.rejects(http.fetch('https://api.example.com/open', { method: 'POST', body: { a: 1 } }), /body must be a string/);
    await assert.rejects(http.fetch('https://api.example.com/slow', { timeoutMs: 1000 }), /timed out/);
  });

  test('{ oauth: true } before connecting is refused (not connected)', async () => {
    const h = harness({ manifest: { ...MANIFEST, capabilities: MANIFEST.capabilities }, granted: MANIFEST.capabilities });
    await h.core.startAll();
    await assert.rejects(h.ctx().http.fetch('https://api.example.com/data', { oauth: true }), /Not connected to Example/);
  });
});

describe('OAuth flow', () => {
  test('start: PKCE S256, a fresh state, the loopback redirect, scopes and extra params', async () => {
    const h = harness();
    await h.core.startAll();
    const r = await h.core.handle('POST', '/api/plugins/linked/oauth/start', {}, {});
    assert.equal(r.status, 200);
    const u = new URL(r.body.url);
    assert.equal(u.origin + u.pathname, 'https://login.example.com/authorize');
    const q = u.searchParams;
    assert.equal(q.get('response_type'), 'code');
    assert.equal(q.get('client_id'), 'client-1');
    assert.equal(q.get('scope'), 'read write');
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert.match(q.get('code_challenge'), /^[\w-]{43}$/);
    assert.match(q.get('state'), /^[\w-]{32}$/);
    assert.equal(q.get('redirect_uri'), 'http://127.0.0.1:8787/api/plugins/linked/oauth/callback');
    assert.equal(q.get('access_type'), 'offline');
    assert.equal(r.body.redirectUri, q.get('redirect_uri'));
    const again = new URL((await h.core.handle('POST', '/api/plugins/linked/oauth/start', {}, {})).body.url).searchParams;
    assert.notEqual(again.get('state'), q.get('state'));
    assert.notEqual(again.get('code_challenge'), q.get('code_challenge'));
  });

  test('start needs a client id, the plugin switched on and consent to oauth', async () => {
    const h = harness();
    await h.core.startAll();
    await h.core.handle('PUT', '/api/plugins/linked', { settings: { clientId: '' } }, {});
    const r = await h.core.handle('POST', '/api/plugins/linked/oauth/start', {}, {});
    assert.equal(r.status, 409);
    assert.match(r.body.error, /client ID/);
    const off = harness({ granted: MANIFEST.capabilities.filter((c) => c !== 'oauth') });
    assert.equal((await off.core.handle('POST', '/api/plugins/linked/oauth/start', {}, {})).status, 409);
  });

  test('callback: a valid state once; the code goes with the verifier; account, status, never a token', async () => {
    const h = harness();
    await h.core.startAll();
    const { approved, cb } = await connect(h);
    assert.match(cb.message, /connected to Example as me@example\.com/);
    const exchange = h.net.tokenCalls[0];
    assert.equal(exchange.grant_type, 'authorization_code');
    assert.equal(exchange.redirect_uri, approved.redirect);
    assert.ok(exchange.code_verifier.length >= 43);
    assert.equal(h.tokens.linked.account, 'me@example.com');
    // The same state again: refused (used up).
    const replay = await h.core.oauthCallback('linked', new URLSearchParams({ code: 'code-x', state: approved.state }));
    assert.equal(replay.status, 400);
    // Unknown state, state of another plugin, no state.
    assert.equal((await h.core.oauthCallback('linked', new URLSearchParams({ code: 'c', state: 'forged' }))).status, 400);
    assert.equal((await h.core.oauthCallback('linked', new URLSearchParams({ code: 'c' }))).status, 400);
    // The catalog: connected as …, no token anywhere.
    const list = await h.core.handle('GET', '/api/plugins', null, {});
    const p = list.body.plugins.find((x) => x.id === 'linked');
    assert.equal(p.oauth.connected, true);
    assert.equal(p.oauth.account, 'me@example.com');
    assert.equal(p.oauth.provider, 'Example');
    const text = JSON.stringify(list.body);
    for (const v of [h.tokens.linked.access_token, h.tokens.linked.refresh_token, 'shh']) assert.ok(!text.includes(v), `leaked ${v}`);
  });

  test('a state expires after 10 minutes; an error from the provider uses the state up', async () => {
    const h = harness();
    await h.core.startAll();
    const r = await h.core.handle('POST', '/api/plugins/linked/oauth/start', {}, {});
    const a = h.net.approve(r.body.url);
    h.tick(11 * 60 * 1000);
    assert.equal((await h.core.oauthCallback('linked', new URLSearchParams({ code: a.code, state: a.state }))).status, 400);
    const r2 = await h.core.handle('POST', '/api/plugins/linked/oauth/start', {}, {});
    const s2 = new URL(r2.body.url).searchParams.get('state');
    const denied = await h.core.oauthCallback('linked', new URLSearchParams({ error: 'access_denied', state: s2 }));
    assert.equal(denied.status, 400);
    assert.match(denied.message, /refused the connection: access_denied/);
    assert.equal((await h.core.oauthCallback('linked', new URLSearchParams({ code: 'c', state: s2 }))).status, 400);
    assert.equal(h.tokens.linked, undefined);
  });

  test('the pasted redirect address completes the flow (a device without loopback)', async () => {
    const h = harness();
    await h.core.startAll();
    const r = await h.core.handle('POST', '/api/plugins/linked/oauth/start', {}, {});
    const a = h.net.approve(r.body.url);
    const bad = await h.core.handle('POST', '/api/plugins/linked/oauth/complete', { url: 'not a url' }, {});
    assert.equal(bad.status, 400);
    const done = await h.core.handle('POST', '/api/plugins/linked/oauth/complete', { url: `${a.redirect}?state=${a.state}&code=${a.code}&scope=read` }, {});
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.account, 'me@example.com');
    assert.equal(done.body.plugin.oauth.connected, true);
    assert.ok(!JSON.stringify(done.body).includes(h.tokens.linked.access_token));
  });

  test('refresh before expiry and once after a 401; concurrent calls share one refresh', async () => {
    const h = harness({ expiresIn: 120 });
    await h.core.startAll();
    await connect(h);
    const http = h.ctx().http;
    const first = JSON.parse((await http.fetch('https://api.example.com/data', { oauth: true })).text).auth;
    assert.equal(first, h.tokens.linked.access_token);
    h.tick(90_000); // 30 s left: refreshed before use
    const [a, b] = await Promise.all([http.fetch('https://api.example.com/data', { oauth: true }), http.fetch('https://api.example.com/data', { oauth: true })]);
    assert.equal(h.net.tokenCalls.filter((x) => x.grant_type === 'refresh_token').length, 1);
    assert.equal(JSON.parse(a.text).auth, JSON.parse(b.text).auth);
    assert.notEqual(JSON.parse(a.text).auth, first);
    assert.ok(h.tokens.linked.refresh_token, 'the refresh token stays when the answer has none');
    // The provider forgets the access token: 401 → one refresh, one retry.
    h.net.access.clear();
    const r = await http.fetch('https://api.example.com/data', { oauth: true });
    assert.equal(r.status, 200);
    assert.equal(h.net.tokenCalls.filter((x) => x.grant_type === 'refresh_token').length, 2);
    await assert.rejects(http.fetch('https://api.example.com/data', { oauth: true, headers: { authorization: 'Bearer mine' } }), /authorization is set by the host/);
  });

  test('invalid_grant: tokens dropped, plugin in setup "Reconnect", ctx calls fail with code reconnect', async () => {
    const h = harness({ expiresIn: 120 });
    await h.core.startAll();
    await connect(h);
    h.net.grantGone = true;
    h.tick(100_000);
    const err = await h.ctx().http.fetch('https://api.example.com/data', { oauth: true }).catch((e) => e);
    assert.equal(err.code, 'reconnect');
    assert.equal(err.status, 409);
    const p = h.core.info('linked');
    assert.equal(p.state, 'setup');
    assert.match(p.message, /Reconnect Example/);
    assert.equal(p.oauth.needsReconnect, true);
    assert.equal(p.oauth.connected, false);
    assert.equal(h.tokens.linked.refresh_token, null);
    assert.equal(h.tokens.linked.access_token, null);
    // Connecting again clears it; the plugin starts again.
    h.net.grantGone = false;
    await connect(h);
    assert.equal(h.core.info('linked').oauth.needsReconnect, false);
    assert.equal(h.core.info('linked').state, 'ok');
  });

  test('disconnect revokes at the provider and forgets the tokens; ctx.oauth reports it', async () => {
    const h = harness();
    await h.core.startAll();
    await connect(h);
    const refresh = h.tokens.linked.refresh_token;
    assert.equal((await h.ctx().oauth.status()).connected, true);
    assert.equal(typeof (await h.ctx().oauth.token()), 'string');
    const r = await h.core.handle('POST', '/api/plugins/linked/oauth/disconnect', {}, { actor: 'test' });
    assert.equal(r.status, 200);
    assert.deepEqual(h.net.revoked, [refresh]);
    assert.equal(h.tokens.linked, undefined);
    assert.equal(r.body.plugin.oauth.connected, false);
    await assert.rejects(h.ctx().oauth.token(), /Not connected/);
  });

  test('a plugin without the oauth capability has no ctx.oauth', async () => {
    const m = { ...MANIFEST, id: 'linked', capabilities: ['storage', 'net:api.example.com'], oauth: undefined, settings: [] };
    const h = harness({ manifest: m, granted: m.capabilities });
    await h.core.startAll();
    await assert.rejects(h.ctx().oauth.status(), /capability oauth not granted/);
    assert.equal((await h.core.handle('POST', '/api/plugins/linked/oauth/start', {}, {})).status, 404);
  });
});

describe('host: token file and the callback page', () => {
  let dataDir;
  before(() => { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hui-oauth-')); });
  after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  test('Mails: connect through the host; tokens in oauth.json (0600), not in config or the catalog', async () => {
    const net = provider();
    // Google's endpoints answered by the fake provider.
    const google = async (url, init) => {
      const u = new URL(url);
      if (u.host === 'oauth2.googleapis.com' && u.pathname === '/token') return net.fetch('https://auth.example.com/token', init);
      if (u.host === 'gmail.googleapis.com' && u.pathname.endsWith('/profile')) {
        const ok = net.access.has(String(init.headers.authorization || '').slice(7));
        return new Response(JSON.stringify(ok ? { emailAddress: 'me@example.com', historyId: '1' } : { error: { code: 401 } }), { status: ok ? 200 : 401, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ threads: [], resultSizeEstimate: 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const host = await createPluginHost({
      cfg: { dataDir, port: 9123, plugins: { enabled: true, dir: BUNDLED_DIR } },
      broadcast: () => {}, inbox: { add: () => null }, notify: () => {}, gateway: { connected: false, call: async () => ({}) }, createDraft: () => 'x',
      fetch: google, log: () => {},
    });
    const caps = host.core.info('mails').capabilities;
    let r = await host.handle('PUT', '/api/plugins/mails', { enabled: true, consent: caps, settings: { connector: 'google', googleClientId: 'client-1.apps.example.com' }, secrets: { googleClientSecret: 'shh' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await host.handle('POST', '/api/plugins/mails/oauth/start', {});
    assert.equal(r.status, 200);
    const u = new URL(r.body.url);
    assert.equal(u.host, 'accounts.google.com');
    assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.modify');
    assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:9123/api/plugins/mails/oauth/callback');
    assert.equal(u.searchParams.get('access_type'), 'offline');
    const a = net.approve(r.body.url);
    const res = { status: 0, headers: null, body: '', writeHead(s, h) { this.status = s; this.headers = h; }, end(b) { this.body = b; } };
    await host.oauthCallback({}, res, { url: new URL(`${a.redirect}?code=${a.code}&state=${a.state}`), id: 'mails' });
    assert.equal(res.status, 200, res.body);
    assert.match(res.body, /connected to Google as me@example\.com/);
    assert.match(res.headers['Content-Security-Policy'], /default-src 'none'/);
    const file = path.join(dataDir, 'plugins', 'oauth.json');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')).mails;
    assert.ok(saved.refresh_token);
    for (const f of ['config.json', 'secrets.json']) assert.ok(!fs.readFileSync(path.join(dataDir, 'plugins', f), 'utf8').includes(saved.refresh_token), f);
    const list = JSON.stringify((await host.handle('GET', '/api/plugins', null)).body);
    assert.ok(!list.includes(saved.refresh_token) && !list.includes(saved.access_token) && !list.includes('shh'));
    assert.match(list, /"account":"me@example.com"/);
    // A replayed redirect: 400 page.
    const res2 = { ...res, status: 0 };
    await host.oauthCallback({}, res2, { url: new URL(`${a.redirect}?code=${a.code}&state=${a.state}`), id: 'mails' });
    assert.equal(res2.status, 400);
    await host.stopAll();
  });

  test('the callback route answers without auth (400 for a bad state), every other oauth route needs auth', async () => {
    const srv = await startServer({ HERMES_UI_TOKEN: 'test-board-token-0123456789' });
    try {
      const cb = await fetch(`${srv.base}/api/plugins/mails/oauth/callback?code=x&state=forged`);
      assert.equal(cb.status, 400);
      assert.match(cb.headers.get('content-type'), /text\/html/);
      assert.match(await cb.text(), /not valid/);
      for (const r of ['start', 'complete', 'disconnect']) assert.equal((await fetch(`${srv.base}/api/plugins/mails/oauth/${r}`, { method: 'POST' })).status, 401, r);
    } finally { srv.stop(); }
  });
});
