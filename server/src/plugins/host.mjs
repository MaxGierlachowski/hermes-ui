// The plugin host on the backend: finds the plugins bundled in server/plugins/<id>/ (plugin.json +
// server.mjs), refuses modules that import anything but api.mjs, keeps enable state, consent and settings in
// <data>/plugins/config.json and secrets in <data>/plugins/secrets.json (both 0600), and connects the core
// (core.mjs) to inbox, push, the Hermes gateway and HTTP. v1 runs first-party plugins in-process; the ctx is
// async and JSON-only, so a later version can move them into a child process without changing the API.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPluginCore, validateManifest } from './core.mjs';
import { createJsonStore, readJsonFile, writeJsonFile } from './json-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BUNDLED_DIR = path.resolve(HERE, '..', '..', 'plugins');
const API_FILE = path.join(HERE, 'api.mjs');
const MAX_BODY = 1024 * 1024;

/**
 * Problems with a plugin module's source (empty = fine). A plugin may import api.mjs and its own sibling
 * modules (./x.mjs), nothing else, and must not reach for ambient authority (process, fetch, eval, …).
 * A tripwire for reviewed first-party code, not a sandbox (docs/security.md "Plugins").
 */
export function lintPluginSource(src, file) {
  const problems = [];
  const code = String(src).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
  const dir = path.dirname(file);
  const specs = [...code.matchAll(/\b(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g)].map((m) => m[1] || m[2]);
  for (const s of specs) {
    const resolved = s.startsWith('.') ? path.resolve(dir, s) : null;
    const sibling = resolved && path.dirname(resolved) === dir && /^\.\/[\w-]+\.mjs$/.test(s);
    if (resolved !== API_FILE && !sibling) problems.push(`imports ${s} (only ../../src/plugins/api.mjs and ./<file>.mjs are allowed)`);
  }
  const banned = [
    [/\bimport\s*\(/, 'dynamic import()'],
    [/\brequire\s*\(/, 'require()'],
    [/\bprocess\s*[.[]/, 'process'],
    [/\bglobalThis\b/, 'globalThis'],
    [/\bfetch\s*\(/, 'fetch()'],
    [/\b(?:WebSocket|XMLHttpRequest|EventSource)\b/, 'network objects'],
    [/\beval\s*\(/, 'eval()'],
    [/\bnew\s+Function\s*\(/, 'new Function()'],
  ];
  for (const [re, what] of banned) if (re.test(code)) problems.push(`uses ${what}`);
  return problems;
}

/** Loads every plugin folder under `dir`; a broken plugin comes back with `error` instead of failing the rest. */
export async function loadBundledPlugins(dir = BUNDLED_DIR, log = () => {}) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { return out; }
  for (const name of names) {
    const base = path.join(dir, name);
    const mf = path.join(base, 'plugin.json');
    if (!fs.existsSync(mf)) continue;
    const manifest = readJsonFile(mf, null);
    const errors = validateManifest(manifest, name);
    if (errors.length) { log('error', name, `invalid manifest: ${errors.join('; ')}`); continue; }
    const entry = path.join(base, 'server.mjs');
    try {
      const modules = fs.readdirSync(base).filter((f) => f.endsWith('.mjs'));
      const problems = modules.flatMap((f) => lintPluginSource(fs.readFileSync(path.join(base, f), 'utf8'), path.join(base, f)).map((x) => `${f}: ${x}`));
      if (problems.length) throw new Error(`refused: ${problems.join('; ')}`);
      const mod = await import(pathToFileURL(entry).href);
      if (!mod.default || typeof mod.default !== 'object') throw new Error('server.mjs has no default export (definePlugin(...))');
      out.push({ manifest, definition: mod.default });
    } catch (err) {
      log('error', name, `could not load: ${err.message}`);
      out.push({ manifest, error: err.message });
    }
  }
  return out;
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
 */
export async function createPluginHost({ cfg, broadcast, inbox, notify, gateway, createDraft, log: logFn }) {
  const log = logFn || ((level, id, msg) => (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`plugin ${id}: ${msg}`));
  const off = {
    async http(req, res, { path: p, send }) {
      if (p === '/api/plugins' && req.method === 'GET') return send(res, 200, { plugins: [], viewVersion: 1, enabled: false });
      return send(res, 404, { error: 'plugins are off (HERMES_UI_PLUGINS=off)' });
    },
    async startAll() {},
    async stopAll() {},
    core: null,
  };
  if (!cfg.plugins?.enabled) return off;

  const root = path.join(cfg.dataDir, 'plugins');
  const configFile = path.join(root, 'config.json');
  const secretsFile = path.join(root, 'secrets.json');
  let secrets = readJsonFile(secretsFile, {}) || {};
  const loaded = await loadBundledPlugins(cfg.plugins.dir || BUNDLED_DIR, log);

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
        call: (method, params, timeoutMs) => gateway.call(method, params, timeoutMs),
      },
      hash: (s) => crypto.createHash('sha256').update(s).digest('hex'),
      token: () => crypto.randomBytes(24).toString('base64url'),
      log,
    },
  });

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw Object.assign(new Error('payload too large'), { status: 413 });
      chunks.push(c);
    }
    if (!chunks.length) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('body is not valid JSON'), { status: 400 }); }
  }

  return {
    core,
    /** /api/plugins/* behind the auth gate (server.mjs). */
    async http(req, res, { url, path: p, actor, send }) {
      let body = null;
      if (req.method === 'POST' || req.method === 'PUT') {
        try { body = await readBody(req); } catch (err) { return send(res, err.status || 400, { error: err.message }); }
      }
      const r = await core.handle(req.method, p, body, { actor, query: url.searchParams });
      return send(res, r.status, r.body);
    },
    startAll: () => core.startAll(),
    stopAll: () => core.stopAll(),
  };
}
