// The plugin host on the backend: finds the plugins bundled in server/plugins/<id>/ (plugin.json +
// server.mjs) and the ones the user installed (ZIP or URL) in <data>/plugin-packages/<id>/<hash>/, refuses
// modules that import anything but api.mjs, keeps enable state, consent and settings in
// <data>/plugins/config.json and secrets in <data>/plugins/secrets.json (both 0600), and connects the core
// (core.mjs) to inbox, push, the Hermes gateway and HTTP. Plugins run in-process; the ctx is async and
// JSON-only, so a later version can move them into a child process without changing the API.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPluginCore, validateManifest } from './core.mjs';
import { PluginError } from './api.mjs';
import { httpsHost } from './oauth.mjs';
import { createJsonStore, readJsonFile, writeJsonFile } from './json-store.mjs';
import { fetchPackage, readPackage } from './install.mjs';
import { fmtBytes } from './zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BUNDLED_DIR = path.resolve(HERE, '..', '..', 'plugins');
const API_FILE = path.join(HERE, 'api.mjs');
const MAX_BODY = 1024 * 1024;
const ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
// `src` is the folder of the api.mjs shim in plugin-packages/ (see below).
const RESERVED_IDS = new Set(['src']);
export const INSTALL_LIMITS = Object.freeze({
  zipBytes: 10 * 1024 * 1024, // packed (upload or download)
  unpackedBytes: 50 * 1024 * 1024,
  entries: 500,
  bodyBytes: 15 * 1024 * 1024, // POST /api/plugins/install: the ZIP as base64 in JSON
  downloadMs: 30_000,
  stagingMs: 10 * 60 * 1000, // a staged package waits this long for its confirmation
});

const fail = (message, status = 400, extra) => Object.assign(new Error(message), { status, ...(extra ? { extra } : {}) });

// ctx.http.fetch (net:<host>, ADR 0024): the answer is read up to this size, redirects only to declared hosts.
export const NET_LIMITS = Object.freeze({ maxBytes: 25 * 1024 * 1024, maxRedirects: 3 });
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * One https request for a plugin (or the host's OAuth calls): only to hosts `allow` accepts, also after a
 * redirect (Authorization is dropped when the host changes), with a timeout and a bounded answer.
 * Answers { status, ok, headers (lower-case, no set-cookie), text }; network failures are PluginErrors.
 */
export async function netFetch(fetchImpl, url, init, { allow, timeoutMs = 30_000, maxBytes = NET_LIMITS.maxBytes, maxRedirects = NET_LIMITS.maxRedirects } = {}) {
  let current = String(url);
  let method = init.method || 'GET';
  let body = init.body;
  let headers = { ...(init.headers || {}) };
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; ; hop++) {
    const host = httpsHost(current);
    if (!host || !allow(host)) throw new PluginError(`http.fetch: ${host || current.slice(0, 100)} is not a declared host`, 409);
    let res;
    try {
      res = await fetchImpl(current, { method, headers, ...(body != null ? { body } : {}), redirect: 'manual', signal });
    } catch (err) {
      const timeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw new PluginError(`http.fetch ${host}: ${timeout ? `timed out after ${Math.round(timeoutMs / 1000)} s` : err?.cause?.code || err?.message || err}`, timeout ? 504 : 502);
    }
    if (REDIRECTS.has(res.status) && res.headers.get('location')) {
      res.body?.cancel?.().catch(() => {});
      if (hop >= maxRedirects) throw new PluginError(`http.fetch ${host}: too many redirects`, 502);
      const next = new URL(res.headers.get('location'), current).toString();
      const nextHost = httpsHost(next);
      if (!nextHost || !allow(nextHost)) throw new PluginError(`http.fetch ${host}: redirect to ${nextHost || 'a non-https URL'}, which is not declared`, 502);
      if (nextHost !== host) { const { authorization: _a, ...rest } = headers; headers = rest; }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) { method = 'GET'; body = undefined; }
      current = next;
      continue;
    }
    const chunks = [];
    let size = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        let r;
        try { r = await reader.read(); } catch (err) { throw new PluginError(`http.fetch ${host}: ${err?.name === 'TimeoutError' ? 'timed out' : err?.message || err}`, 504); }
        if (r.done) break;
        size += r.value.length;
        if (size > maxBytes) { reader.cancel().catch(() => {}); throw new PluginError(`http.fetch ${host}: the answer is larger than ${fmtBytes(maxBytes)}`, 502); }
        chunks.push(r.value);
      }
    }
    const out = {};
    for (const [k, v] of res.headers) if (k !== 'set-cookie') out[k] = v;
    return { status: res.status, ok: res.ok, headers: out, text: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8') };
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/** The page the browser shows after the provider's redirect (no app around it, no script). */
function callbackPage(ok, message) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hermes UI</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:Canvas;color:CanvasText}main{max-width:28rem;padding:2rem}h1{font-size:1.1rem}</style></head>
<body><main><h1>${ok ? 'Connected' : 'Not connected'}</h1><p>${esc(message)}</p></main></body></html>`;
}

/**
 * Problems with a plugin module's source (empty = fine). A plugin may import api.mjs and its own sibling
 * modules (./x.mjs), nothing else, and must not reach for ambient authority (process, fetch, eval, …): the
 * network goes through ctx.http.fetch, which only reaches the hosts the manifest declared (net:<host>).
 * A tripwire for reviewed first-party code, not a sandbox (docs/security.md "Plugins").
 */
export function lintPluginSource(src, file, apiFile = API_FILE) {
  const problems = [];
  const code = String(src).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
  const dir = path.dirname(file);
  const specs = [...code.matchAll(/\b(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g)].map((m) => m[1] || m[2]);
  for (const s of specs) {
    const resolved = s.startsWith('.') ? path.resolve(dir, s) : null;
    const sibling = resolved && path.dirname(resolved) === dir && /^\.\/[\w-]+\.mjs$/.test(s);
    if (resolved !== apiFile && !sibling) problems.push(`imports ${s} (only ../../src/plugins/api.mjs and ./<file>.mjs are allowed)`);
  }
  const banned = [
    [/\bimport\s*\(/, 'dynamic import()'],
    [/\brequire\s*\(/, 'require()'],
    [/\bprocess\s*[.[]/, 'process'],
    [/\bglobalThis\b/, 'globalThis'],
    // The network only through ctx.http.fetch (net:<host>): a bare fetch, also aliased, is refused.
    [/(^|[^.\w$])fetch\b/, 'fetch() (use ctx.http.fetch)'],
    [/\b(?:global|window|self)\s*[.[]/, 'global objects'],
    [/\b(?:WebSocket|XMLHttpRequest|EventSource)\b/, 'network objects'],
    [/\beval\s*\(/, 'eval()'],
    [/\bnew\s+Function\s*\(/, 'new Function()'],
  ];
  for (const [re, what] of banned) if (re.test(code)) problems.push(`uses ${what}`);
  return problems;
}

/** Problems of every module next to plugin.json in `base`, as "file: problem". */
function lintDir(base, apiFile) {
  const modules = fs.readdirSync(base).filter((f) => f.endsWith('.mjs'));
  return modules.flatMap((f) => lintPluginSource(fs.readFileSync(path.join(base, f), 'utf8'), path.join(base, f), apiFile).map((x) => `${f}: ${x}`));
}

// ESM modules stay cached for the life of the process. Installed versions live in a folder per content
// hash, so an update loads fresh modules; loading the same folder again (reload, reinstall of identical
// code) busts only the entry module with ?v=<n>: its sibling modules keep their first instance.
const imported = new Map(); // entry file -> times imported
async function importEntry(entry) {
  const n = imported.get(entry) || 0;
  imported.set(entry, n + 1);
  const url = pathToFileURL(entry).href;
  const mod = await import(n ? `${url}?v=${n}` : url);
  if (!mod.default || typeof mod.default !== 'object') throw new Error('server.mjs has no default export (definePlugin(...))');
  return mod.default;
}

/** Lints and imports one plugin folder whose manifest is valid; a failure comes back as `error`. */
async function loadPluginDir(base, manifest, apiFile, log) {
  try {
    const problems = lintDir(base, apiFile);
    if (problems.length) throw new Error(`refused: ${problems.join('; ')}`);
    return { manifest, definition: await importEntry(path.join(base, 'server.mjs')) };
  } catch (err) {
    log('error', manifest.id, `could not load: ${err.message}`);
    return { manifest, error: err.message };
  }
}

async function loadBundledOne(dir, name, log) {
  const base = path.join(dir, name);
  const mf = path.join(base, 'plugin.json');
  if (!fs.existsSync(mf)) return null;
  const manifest = readJsonFile(mf, null);
  const errors = validateManifest(manifest, name);
  if (errors.length) { log('error', name, `invalid manifest: ${errors.join('; ')}`); return null; }
  return { ...(await loadPluginDir(base, manifest, API_FILE, log)), source: 'bundled' };
}

const bundledNames = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'plugin.json'))).map((d) => d.name).sort(); } catch { return []; }
};

/** Loads every plugin folder under `dir`; a broken plugin comes back with `error` instead of failing the rest. */
export async function loadBundledPlugins(dir = BUNDLED_DIR, log = () => {}) {
  const out = [];
  for (const name of bundledNames(dir)) {
    const p = await loadBundledOne(dir, name, log);
    if (p) out.push(p);
  }
  return out;
}

/** The content hash of a package (its folder name): paths and bytes of every file. */
function packageHash(files) {
  const h = crypto.createHash('sha256');
  for (const f of [...files].sort((a, b) => (a.rel < b.rel ? -1 : 1))) h.update(`${f.rel}\0${f.data.length}\0`).update(f.data);
  return h.digest('hex').slice(0, 16);
}

const envKey = (id, key) => `HERMES_UI_PLUGIN_${id}_${key}`.toUpperCase().replace(/[^A-Z0-9_]/g, '_');

/**
 * @param {object} o
 * @param {{ dataDir: string, plugins: { enabled: boolean, dev: boolean, dir?: string } }} o.cfg
 * @param {(event: string, data: unknown) => void} o.broadcast  SSE to all clients
 * @param {{ add(entry: object): object | null }} o.inbox
 * @param {(ev: object) => void} o.notify  push (server.mjs notify())
 * @param {{ connected: boolean, call(method: string, params: object, timeoutMs?: number): Promise<unknown> }} o.gateway
 * @param {(o: { title?: string, text: string }) => string} o.createDraft  a Hermes chat in New Task that starts when the user sends it
 * @param {(id: string) => string | null} [o.findChat]  the chat's current id (a started draft → its session), null when it is gone
 * @param {(level: string, id: string, msg: string) => void} [o.log]
 * @param {typeof fetch} [o.fetch]  for URL installs and plugins' ctx.http.fetch (tests inject one)
 * @param {Partial<typeof INSTALL_LIMITS>} [o.limits]
 * @param {() => number} [o.now]
 */
export async function createPluginHost({ cfg, broadcast, inbox, notify, gateway, createDraft, findChat = () => null, log: logFn, fetch: fetchImpl = globalThis.fetch, limits: limitsIn, now = Date.now }) {
  const log = logFn || ((level, id, msg) => (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`plugin ${id}: ${msg}`));
  const off = {
    async http(req, res, { path: p, send }) {
      if (p === '/api/plugins' && req.method === 'GET') return send(res, 200, { plugins: [], viewVersion: 1, enabled: false });
      return send(res, 404, { error: 'plugins are off (HERMES_UI_PLUGINS=off)' });
    },
    async handle(method, p) {
      if (p === '/api/plugins' && method === 'GET') return { status: 200, body: { plugins: [], viewVersion: 1, enabled: false } };
      return { status: 404, body: { error: 'plugins are off (HERMES_UI_PLUGINS=off)' } };
    },
    async oauthCallback(req, res) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(callbackPage(false, 'Plugins are off on this backend.'));
    },
    async startAll() {},
    async stopAll() {},
    core: null,
  };
  if (!cfg.plugins?.enabled) return off;

  const limits = { ...INSTALL_LIMITS, ...(limitsIn || {}) };
  const root = path.join(cfg.dataDir, 'plugins');
  const configFile = path.join(root, 'config.json');
  const secretsFile = path.join(root, 'secrets.json');
  let secrets = readJsonFile(secretsFile, {}) || {};
  // OAuth tokens of plugins (the oauth capability): like secrets, 0600, never sent to a client.
  const oauthFile = path.join(root, 'oauth.json');
  let oauthTokens = readJsonFile(oauthFile, {}) || {};
  const setTokens = (id, v) => {
    oauthTokens = { ...oauthTokens };
    if (v == null) delete oauthTokens[id];
    else oauthTokens[id] = v;
    writeJsonFile(oauthFile, oauthTokens);
  };
  const bundledDir = cfg.plugins.dir || BUNDLED_DIR;
  const loaded = await loadBundledPlugins(bundledDir, log);
  const bundledIds = new Set(bundledNames(bundledDir));

  // ---------- installed packages ----------
  // <data>/plugin-packages/<id>/<hash>/ (code), installed.json (bookkeeping), .staging/<token>/ (checked,
  // not yet confirmed), src/plugins/api.mjs: a one-line re-export of the real api.mjs, so a package written
  // like a bundled plugin (import … from '../../src/plugins/api.mjs') resolves to the same module instance.
  const pkgRoot = path.resolve(cfg.dataDir, 'plugin-packages');
  const stagingRoot = path.join(pkgRoot, '.staging');
  const installedFile = path.join(pkgRoot, 'installed.json');
  const shimFile = path.join(pkgRoot, 'src', 'plugins', 'api.mjs');
  fs.mkdirSync(path.dirname(shimFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(shimFile, `export * from ${JSON.stringify(pathToFileURL(API_FILE).href)};\n`, { mode: 0o600 });
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  let installed = readJsonFile(installedFile, {}) || {};
  const saveInstalled = () => writeJsonFile(installedFile, installed);
  const installedDir = (id) => {
    const dir = path.resolve(pkgRoot, String(installed[id]?.dir || ''));
    if (!dir.startsWith(path.join(pkgRoot, id) + path.sep)) throw new Error('installed.json points outside its package folder');
    return dir;
  };
  const installedInfo = (r) => ({ from: r.from, kind: r.kind, at: r.at });

  async function loadInstalled(id) {
    const r = installed[id];
    const stub = { id, name: id, version: String(r?.version || '0.0.0'), apiVersion: 1, capabilities: [], tabs: [] };
    const out = (x) => ({ ...x, source: 'installed', installed: installedInfo(r) });
    let base;
    try { base = installedDir(id); } catch (err) { log('error', id, `could not load: ${err.message}`); return out({ manifest: stub, error: err.message }); }
    const manifest = readJsonFile(path.join(base, 'plugin.json'), null);
    const errors = manifest ? validateManifest(manifest, id) : ['plugin.json is missing or not JSON'];
    if (errors.length) { log('error', id, `could not load: invalid manifest: ${errors.join('; ')}`); return out({ manifest: stub, error: `invalid manifest: ${errors.join('; ')}` }); }
    return out(await loadPluginDir(base, manifest, shimFile, log));
  }

  for (const id of Object.keys(installed).sort()) {
    if (!ID_RE.test(id) || RESERVED_IDS.has(id)) { log('error', id, 'installed package ignored: invalid id'); continue; }
    if (bundledIds.has(id)) { log('warn', id, 'installed package ignored: a bundled plugin has this id'); continue; }
    loaded.push(await loadInstalled(id));
  }

  const core = createPluginCore({
    plugins: loaded,
    deps: {
      dev: !!cfg.plugins.dev,
      config: { load: () => readJsonFile(configFile, { plugins: {} }), save: (c) => writeJsonFile(configFile, c) },
      secrets: {
        get: (id, key) => process.env[envKey(id, key)] || secrets[id]?.[key] || null,
        has: (id, key) => !!(process.env[envKey(id, key)] || secrets[id]?.[key]),
        set: (id, key, value) => {
          secrets = { ...secrets, [id]: { ...(secrets[id] || {}) } };
          if (value == null) delete secrets[id][key];
          else secrets[id][key] = value;
          writeJsonFile(secretsFile, secrets);
        },
      },
      storage: (id) => createJsonStore(path.join(root, id)),
      broadcast,
      // Entries of a plugin: kind automation, source plugin, grouped by the plugin's name. No push here;
      // that needs the push capability (ctx.push.notify).
      inbox: (e) => inbox.add({
        id: e.key ? `plugin:${e.plugin}:${e.key}` : `plugin:${e.plugin}:${crypto.randomUUID()}`,
        kind: 'automation', source: 'plugin', plugin: e.plugin, group: e.pluginName,
        status: e.level === 'error' ? 'error' : 'ok', level: e.level,
        title: e.title, text: (e.text || e.body).replace(/\s+/g, ' ').trim().slice(0, 300), body: e.body || e.text,
        sessionId: null, ...(e.item ? { pluginItem: e.item } : {}),
      }),
      push: (m) => notify({
        category: 'plugins', source: 'plugin', title: m.title, body: m.body,
        tag: `plugin:${m.plugin}`, url: m.item ? `#/plugin:${m.plugin}/${encodeURIComponent(m.item)}` : `#/plugin:${m.plugin}`, ttl: 86400,
      }),
      // Every external action (approved or failed) leaves an entry: who, what, when.
      audit: (a) => inbox.add({
        id: `plugin-audit:${crypto.randomUUID()}`, kind: 'automation', source: 'plugin', plugin: a.plugin, group: a.pluginName,
        status: a.ok ? 'ok' : 'error', level: a.ok ? 'info' : 'error', read: a.ok,
        title: a.summary, text: `${a.ok ? '✓' : '✗'} ${a.action} · ${a.actor || '?'}${a.error ? ` · ${a.error}` : ''}`.slice(0, 300),
        body: `**${a.summary}**\n\nAction \`${a.action}\` of ${a.pluginName}, approved by ${a.actor || 'unknown'}: ${a.ok ? 'done' : `failed (${a.error})`}.`,
        sessionId: null, pluginItem: a.item,
      }),
      hermes: {
        connected: () => !!gateway.connected,
        chat: async ({ title, text }) => ({ sessionId: createDraft({ title, text }) }),
        findChat: async (id) => { const sid = findChat(id); return sid ? { sessionId: sid } : null; },
        call: (method, params, timeoutMs) => gateway.call(method, params, timeoutMs),
      },
      hash: (s) => crypto.createHash('sha256').update(s).digest('hex'),
      fetch: (url, init, opts) => netFetch(fetchImpl, url, init, opts),
      oauth: {
        tokens: { get: (id) => oauthTokens[id] || null, set: setTokens },
        random: (n) => crypto.randomBytes(n).toString('base64url'),
        sha256: (s) => crypto.createHash('sha256').update(s).digest('base64url'),
        // The provider redirects the browser to the backend's own loopback address (a desktop OAuth client
        // allows any loopback port); a device elsewhere pastes the address instead (POST …/oauth/complete).
        redirectUri: (id) => `http://127.0.0.1:${cfg.port || 8787}${cfg.basePath || ''}/api/plugins/${id}/oauth/callback`,
      },
      token: () => crypto.randomBytes(24).toString('base64url'),
      log,
      reload: async (id) => (installed[id] && !bundledIds.has(id) ? loadInstalled(id) : bundledIds.has(id) ? loadBundledOne(bundledDir, id, log) : null),
    },
  });

  // ---------- install: stage (checked, nothing runs), confirm, remove ----------
  const staged = new Map(); // token -> { dir, manifest, hash, kind, from, size, files, expiresAt }
  const dropStaged = (token) => {
    const s = staged.get(token);
    staged.delete(token);
    if (s) fs.rmSync(s.dir, { recursive: true, force: true });
  };
  const sweep = () => { for (const [tok, s] of staged) if (s.expiresAt <= now()) dropStaged(tok); };
  const sweeper = setInterval(sweep, 60_000);
  sweeper.unref?.();
  const existingOf = (id) => (installed[id] ? { version: String(installed[id].version), enabled: !!core.info(id)?.enabled } : null);

  async function install(body) {
    sweep();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('body must be a JSON object');
    let buf;
    let source;
    if (body.file != null) {
      const { name, data } = body.file || {};
      if (typeof data !== 'string' || !data) throw fail('file.data must be the ZIP as base64');
      const b64 = data.replace(/^data:[^,]*;base64,/, '').replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw fail('file.data is not base64');
      if (Math.floor(b64.length * 3 / 4) > limits.zipBytes + 3) throw fail(`the ZIP is larger than ${fmtBytes(limits.zipBytes)}`, 413);
      buf = Buffer.from(b64, 'base64');
      if (buf.length > limits.zipBytes) throw fail(`the ZIP is larger than ${fmtBytes(limits.zipBytes)}`, 413);
      source = { kind: 'zip', name: String(name || 'plugin.zip').split(/[\\/]/).pop().slice(0, 200) || 'plugin.zip' };
    } else if (body.url != null) {
      if (typeof body.url !== 'string' || body.url.length > 2000) throw fail('url must be a string');
      const r = await fetchPackage(fetchImpl, body.url, { maxZip: limits.zipBytes, timeoutMs: limits.downloadMs });
      buf = r.buf;
      source = { kind: 'url', url: body.url.trim(), resolved: r.resolved };
    } else throw fail('send { file: { name, data } } or { url }');

    const { files, manifestText } = readPackage(buf, { maxEntries: limits.entries, maxUnpacked: limits.unpackedBytes });
    let manifest;
    try { manifest = JSON.parse(manifestText); } catch { throw fail('plugin.json is not valid JSON'); }
    const errors = validateManifest(manifest);
    if (errors.length) throw fail(`invalid manifest: ${errors.join('; ')}`);
    const id = manifest.id;
    if (RESERVED_IDS.has(id)) throw fail(`the id ${id} is reserved`);
    if (manifest.dev) throw fail('"dev" is only for bundled plugins');
    if (bundledIds.has(id)) throw fail(`a bundled plugin has the id ${id}`, 409);
    const token = crypto.randomBytes(18).toString('base64url');
    const dir = path.join(stagingRoot, token);
    // Lint in memory against the paths the files will have: a refused package never touches the disk.
    const problems = files.filter((f) => f.rel.endsWith('.mjs')).flatMap((f) => lintPluginSource(f.data.toString('utf8'), path.join(dir, f.rel), shimFile).map((x) => `${f.rel}: ${x}`));
    if (problems.length) throw fail(`refused: ${problems.join('; ')}`);
    for (const f of files) {
      const dest = path.resolve(dir, f.rel);
      if (!dest.startsWith(dir + path.sep)) throw fail(`entry ${f.rel} leaves the package folder`);
    }
    try {
      for (const f of files) {
        const dest = path.join(dir, f.rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
        fs.writeFileSync(dest, f.data, { mode: 0o600, flag: 'wx' });
      }
    } catch (err) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw fail(`could not unpack: ${err.message}`, 500);
    }
    const expiresAt = now() + limits.stagingMs;
    staged.set(token, { dir, manifest, hash: packageHash(files), kind: source.kind, from: source.kind === 'zip' ? source.name : source.url, expiresAt });
    return {
      token, expiresAt, id, name: manifest.name, version: manifest.version, description: manifest.description || '', icon: manifest.icon || 'puzzle',
      capabilities: [...manifest.capabilities], oauth: manifest.oauth ? { provider: manifest.oauth.provider, scopes: [...manifest.oauth.scopes] } : null,
      requires: { hermesPlugins: [...(manifest.requires?.hermesPlugins || [])] },
      tabs: manifest.tabs.map((t) => ({ id: t.id, label: t.label })), settings: (manifest.settings || []).length,
      source, size: buf.length, files: files.length, existing: existingOf(id),
    };
  }

  async function confirm(body, actor) {
    sweep();
    const token = typeof body?.token === 'string' ? body.token : '';
    const s = staged.get(token);
    if (!s) throw fail('unknown or expired install token: upload the plugin again', 404);
    const id = s.manifest.id;
    if (bundledIds.has(id)) throw fail(`a bundled plugin has the id ${id}`, 409);
    const previous = installed[id] || null;
    if (previous && body.replace !== true) throw fail(`${s.manifest.name} is already installed (v${previous.version}): confirm with replace to update it`, 409, { existing: existingOf(id) });
    staged.delete(token);
    const rel = `${id}/${s.hash}`;
    const dest = path.join(pkgRoot, id, s.hash);
    try {
      fs.mkdirSync(path.join(pkgRoot, id), { recursive: true, mode: 0o700 });
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(s.dir, dest);
    } catch (err) {
      fs.rmSync(s.dir, { recursive: true, force: true });
      throw fail(`could not install: ${err.message}`, 500);
    }
    installed = { ...installed, [id]: { dir: rel, version: s.manifest.version, kind: s.kind, from: s.from, at: now() } };
    saveInstalled();
    // Older versions of this plugin.
    for (const d of fs.readdirSync(path.join(pkgRoot, id))) if (d !== s.hash) fs.rmSync(path.join(pkgRoot, id, d), { recursive: true, force: true });
    const l = await loadInstalled(id);
    // New: off, nothing granted. Update: keeps enabled and grants; added capabilities wait for consent.
    const plugin = await core.add(l, { fresh: !previous });
    core.log('info', id, previous
      ? `updated v${previous.version} → v${s.manifest.version} from ${s.from} by ${actor || 'unknown'}`
      : `installed v${s.manifest.version} from ${s.from} by ${actor || 'unknown'}`);
    return { plugin: core.info(id) || plugin };
  }

  async function uninstall(id, actor) {
    if (bundledIds.has(id)) throw fail('bundled plugins can only be switched off', 409);
    if (!installed[id]) throw fail('plugin not found', 404);
    const version = installed[id].version;
    await core.remove(id);
    fs.rmSync(path.join(pkgRoot, id), { recursive: true, force: true });
    const { [id]: _gone, ...rest } = installed;
    installed = rest;
    saveInstalled();
    if (secrets[id]) {
      const { [id]: _s, ...others } = secrets;
      secrets = others;
      writeJsonFile(secretsFile, secrets);
    }
    if (oauthTokens[id]) setTokens(id, null);
    fs.rmSync(path.join(root, id), { recursive: true, force: true });
    log('info', id, `removed v${version} by ${actor || 'unknown'}`);
    return { ok: true };
  }

  /** Host routes first (install, confirm, remove), everything else is the core's. */
  async function handle(method, p, body, { actor = null, query = null } = {}) {
    try {
      if (p === '/api/plugins/install' && method === 'POST') return { status: 200, body: await install(body) };
      if (p === '/api/plugins/install/confirm' && method === 'POST') return { status: 200, body: await confirm(body, actor) };
      const m = p.match(/^\/api\/plugins\/([^/]+)$/);
      if (m && method === 'DELETE') {
        let id;
        try { id = decodeURIComponent(m[1]); } catch { throw fail('bad path'); }
        if (!ID_RE.test(id)) throw fail('plugin not found', 404);
        return { status: 200, body: await uninstall(id, actor) };
      }
    } catch (err) {
      const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
      if (status === 500) log('error', 'host', `install: ${err.stack || err.message}`);
      return { status, body: { error: err.message, ...(err.extra || {}) } };
    }
    return core.handle(method, p, body, { actor, query });
  }

  async function readBody(req, max = MAX_BODY) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > max) throw Object.assign(new Error('payload too large'), { status: 413 });
      chunks.push(c);
    }
    if (!chunks.length) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('body is not valid JSON'), { status: 400 }); }
  }

  return {
    core,
    /** The routes as a function (tests): host routes, then the core's. */
    handle,
    /** /api/plugins/* behind the auth gate (server.mjs). */
    async http(req, res, { url, path: p, actor, send }) {
      let body = null;
      if (req.method === 'POST' || req.method === 'PUT') {
        try { body = await readBody(req, p === '/api/plugins/install' ? limits.bodyBytes : MAX_BODY); } catch (err) { return send(res, err.status || 400, { error: err.message }); }
      }
      const r = await handle(req.method, p, body, { actor, query: url.searchParams });
      return send(res, r.status, r.body);
    },
    /** GET /api/plugins/:id/oauth/callback, before the auth gate (server.mjs): a page for the browser. */
    async oauthCallback(req, res, { url, id }) {
      const r = ID_RE.test(id) ? await core.oauthCallback(id, url.searchParams) : { status: 400, ok: false, message: 'unknown plugin' };
      res.writeHead(r.status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
      res.end(callbackPage(r.ok, r.message));
    },
    startAll: () => core.startAll(),
    async stopAll() {
      clearInterval(sweeper);
      await core.stopAll();
    },
  };
}
