// The plugin host's core: registry, manifest checks, capabilities (default deny), settings and secrets,
// the ctx handed to plugins, the approval flow for external actions and the /api/plugins routes as a
// plain function (method, path, body) → { status, body }. No Node imports: host.mjs wires it to files,
// crypto, the gateway, inbox and push; the app's demo mode wires it to memory (app/src/lib/demo-plugins.ts).
// ADR 0015, docs/plugins.md.

import { PluginError, VIEW_VERSION, PLUGIN_API_VERSION, BOARD_COLUMNS } from './api.mjs';

const ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
const CAP_RE = /^(storage|inbox|push|hermes\.chat|hermes\.rpc:[a-z0-9_-]{1,64})$/;
const SETTING_TYPES = ['string', 'number', 'boolean', 'enum', 'secret', 'string[]'];
const ICON_RE = /^[a-z][a-z0-9-]{0,39}$/;
const RPC_METHOD_RE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;
// One approval is good for this long, for exactly one run of the action it was issued for.
export const APPROVAL_TTL_MS = 5 * 60 * 1000;
const MAX_INPUT_CHARS = 200_000;
// Per-plugin log ring (GET /api/plugins/:id/logs).
const LOG_MAX = 200;

const fail = (message, status = 400, extra) => Object.assign(new Error(message), { status, ...(extra ? { extra } : {}) });

/** JSON with sorted keys: the same content always hashes the same. */
export function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** Problems with a manifest (empty = fine). `dirName`: the folder it was loaded from, which must match the id. */
export function validateManifest(m, dirName) {
  const errors = [];
  if (!m || typeof m !== 'object') return ['manifest is not an object'];
  if (!ID_RE.test(m.id || '')) errors.push('id must match [a-z][a-z0-9-]{0,39}');
  if (dirName && m.id !== dirName) errors.push(`id "${m.id}" does not match its folder "${dirName}"`);
  if (typeof m.name !== 'string' || !m.name.trim() || m.name.length > 60) errors.push('name is required (at most 60 characters)');
  if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(m.version)) errors.push('version must be semver');
  if (m.apiVersion !== PLUGIN_API_VERSION) errors.push(`apiVersion must be ${PLUGIN_API_VERSION}`);
  if (m.icon != null && !ICON_RE.test(m.icon)) errors.push('icon must be a lucide icon name');
  if (!Array.isArray(m.capabilities) || m.capabilities.some((c) => !CAP_RE.test(String(c)))) errors.push('capabilities must be a list of storage, inbox, push, hermes.chat, hermes.rpc:<id>');
  if (!Array.isArray(m.tabs) || m.tabs.length > 4 || m.tabs.some((t) => !t || !ID_RE.test(t.id || '') || typeof t.label !== 'string' || !t.label || t.view !== 'board')) errors.push('tabs must be at most 4 of { id, label, view: "board", columns? }');
  for (const t of Array.isArray(m.tabs) ? m.tabs : []) {
    if (t?.columns != null && (!Array.isArray(t.columns) || !t.columns.length || t.columns.length > 12 || t.columns.some((c) => !c || !ID_RE.test(c.id || '') || typeof c.label !== 'string' || !c.label))) errors.push(`tab ${t.id}: columns must be 1–12 of { id, label, tone? }`);
  }
  const keys = new Set();
  for (const s of m.settings || []) {
    if (!s || !/^[a-zA-Z][\w]{0,39}$/.test(s.key || '') || keys.has(s.key)) { errors.push(`setting ${s?.key}: invalid or duplicate key`); continue; }
    keys.add(s.key);
    if (!SETTING_TYPES.includes(s.type)) errors.push(`setting ${s.key}: unknown type ${s.type}`);
    if (typeof s.label !== 'string' || !s.label) errors.push(`setting ${s.key}: label is required`);
    if (s.type === 'enum' && (!Array.isArray(s.options) || !s.options.length)) errors.push(`setting ${s.key}: enum needs options`);
    if (s.type === 'secret' && s.default != null) errors.push(`setting ${s.key}: a secret has no default`);
  }
  return errors;
}

/** One setting value checked against its definition; throws a 400 when it does not fit. */
function cleanValue(def, v) {
  const bad = (why) => fail(`setting ${def.key}: ${why}`);
  switch (def.type) {
    case 'string': {
      if (typeof v !== 'string') throw bad('must be a string');
      if (v.length > (def.multiline ? 20000 : 2000)) throw bad('too long');
      return v;
    }
    case 'number': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) throw bad('must be a number');
      if (def.min != null && n < def.min) throw bad(`must be at least ${def.min}`);
      if (def.max != null && n > def.max) throw bad(`must be at most ${def.max}`);
      return n;
    }
    case 'boolean':
      if (typeof v !== 'boolean') throw bad('must be true or false');
      return v;
    case 'enum':
      if (!def.options.some((o) => o.value === v)) throw bad('is not one of the options');
      return v;
    case 'string[]':
      if (!Array.isArray(v) || v.length > 100 || v.some((x) => typeof x !== 'string' || x.length > 500)) throw bad('must be a list of strings');
      return v.map((x) => x.trim()).filter(Boolean);
    default:
      throw bad('cannot be set here');
  }
}

const withTimeout = (p, ms, what, timers) => new Promise((resolve, reject) => {
  const t = timers.setTimeout(() => reject(fail(`${what}: timed out after ${Math.round(ms / 1000)} s`, 504)), ms);
  Promise.resolve(p).then((v) => { timers.clearTimeout(t); resolve(v); }, (e) => { timers.clearTimeout(t); reject(e); });
});

const isClientError = (err) => (err?.name === 'PluginError' || err instanceof PluginError) && err.status >= 400 && err.status < 500;

/**
 * @param {object} o
 * @param {{ manifest: object, definition?: object, error?: string, source?: 'bundled' | 'installed', installed?: { from: string, kind: string, at: number } | null }[]} o.plugins
 *   loaded plugins (error = could not load)
 * @param {object} o.deps  adapters: config {load, save}, secrets {get, set, has}, storage(id), broadcast(event, data),
 *   inbox(entry), push(msg), audit(entry), hermes {connected(), chat({title,text}), call(method, params, timeoutMs)},
 *   hash(string) → hex, token() → string, now() → ms, log(level, id, msg), timers?, dev?, hookTimeoutMs?, actionTimeoutMs?,
 *   reload?(id) → a freshly loaded plugin (POST /api/plugins/:id/reload; without it: stop + start)
 */
export function createPluginCore({ plugins, deps }) {
  const timers = deps.timers || { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t), setInterval: (f, ms) => setInterval(f, ms), clearInterval: (t) => clearInterval(t) };
  const now = deps.now || (() => Date.now());
  const hookMs = deps.hookTimeoutMs || 30_000;
  const actionMs = deps.actionTimeoutMs || 180_000;
  const reg = new Map(); // id -> entry
  const approvals = new Map(); // token -> { plugin, item, action, hash, expiresAt }
  const logs = new Map(); // id -> [{ at, level, message }]
  let config = normalizeConfig(deps.config.load());

  /** Kept for the plugin (last LOG_MAX lines) and passed on to the host's log. */
  function remember(level, id, msg) {
    const lv = ['info', 'warn', 'error'].includes(level) ? level : 'info';
    const ring = logs.get(id) || [];
    ring.push({ at: now(), level: lv, message: String(msg).slice(0, 4000) });
    if (ring.length > LOG_MAX) ring.splice(0, ring.length - LOG_MAX);
    logs.set(id, ring);
  }
  function log(level, id, msg) {
    if (ID_RE.test(id || '')) remember(level, id, msg);
    deps.log(level, id, msg);
  }

  function normalizeConfig(c) {
    const out = { version: 1, plugins: {} };
    for (const [id, e] of Object.entries(c?.plugins || {})) {
      if (!ID_RE.test(id) || !e || typeof e !== 'object') continue;
      out.plugins[id] = { enabled: !!e.enabled, granted: Array.isArray(e.granted) ? e.granted.filter((x) => CAP_RE.test(String(x))) : [], settings: e.settings && typeof e.settings === 'object' ? e.settings : {} };
    }
    return out;
  }
  const entryOf = (id) => (config.plugins[id] ||= { enabled: false, granted: [], settings: {} });
  const save = () => deps.config.save(config);

  function record(p) {
    const id = p.manifest.id;
    // The host has logged a load error already; the plugin's own log gets it too.
    if (p.error) remember('error', id, `could not load: ${p.error}`);
    return { id, manifest: p.manifest, def: p.definition || null, loadError: p.error || null, source: p.source === 'installed' ? 'installed' : 'bundled', installed: p.installed || null, running: false, state: 'off', message: null, timers: new Set(), ctx: null };
  }
  for (const p of plugins) {
    const id = p.manifest?.id;
    if (!ID_RE.test(id || '') || reg.has(id)) { log('error', id || '?', 'skipped: invalid or duplicate id'); continue; }
    reg.set(id, record(p));
  }
  const visible = (p) => !p.manifest.dev || deps.dev;
  const missingCaps = (p) => p.manifest.capabilities.filter((c) => !entryOf(p.id).granted.includes(c));

  function settingsOf(p) {
    const vals = entryOf(p.id).settings;
    const out = {};
    for (const s of p.manifest.settings || []) {
      if (s.type === 'secret') continue;
      out[s.key] = vals[s.key] !== undefined ? vals[s.key] : s.default !== undefined ? s.default : s.type === 'boolean' ? false : s.type === 'string[]' ? [] : s.type === 'number' ? 0 : '';
    }
    return out;
  }

  function info(p) {
    const icon = p.manifest.icon || 'puzzle';
    const values = settingsOf(p);
    for (const s of p.manifest.settings || []) if (s.type === 'secret') values[s.key] = { configured: !!deps.secrets.has(p.id, s.key) };
    const e = entryOf(p.id);
    return {
      id: p.id, name: p.manifest.name, version: p.manifest.version, description: p.manifest.description || '', icon,
      enabled: e.enabled, capabilities: [...p.manifest.capabilities], granted: [...e.granted],
      state: p.state, message: p.message,
      tabs: p.manifest.tabs.map((t) => ({ id: t.id === p.id ? `plugin:${p.id}` : `plugin:${p.id}.${t.id}`, tab: t.id, label: t.label, icon })),
      settings: (p.manifest.settings || []).map((s) => ({ ...s })),
      values,
      requires: { hermesPlugins: [...(p.manifest.requires?.hermesPlugins || [])] },
      source: p.source,
      installed: p.installed ? { ...p.installed } : null,
    };
  }

  const broadcastList = () => deps.broadcast('plugins', {});
  const emit = (p, type, ids) => deps.broadcast('plugin', { plugin: p.id, type, ...(ids?.length ? { ids: ids.map(String).slice(0, 200) } : {}) });
  function setState(p, state, message = null) {
    if (p.state === state && p.message === message) return;
    p.state = state;
    p.message = message;
    emit(p, 'status');
    broadcastList();
  }

  // ---------- ctx ----------
  function makeCtx(p) {
    const need = (cap) => {
      if (!p.manifest.capabilities.includes(cap) || !entryOf(p.id).granted.includes(cap)) throw new PluginError(`capability ${cap} not granted to plugin ${p.id}`, 403);
    };
    const ctxLog = (level) => (msg) => log(level, p.id, String(msg));
    const guarded = (fn, what) => async () => {
      if (!p.running) return;
      try { await fn(); } catch (err) { log('error', p.id, `${what}: ${err?.message || err}`); }
    };
    const track = (t, clear) => { const h = { t, clear }; p.timers.add(h); return () => { clear(t); p.timers.delete(h); }; };
    let store = null;
    return Object.freeze({
      id: p.id,
      manifest: p.manifest,
      settings: () => settingsOf(p),
      secret: (key) => {
        if (!(p.manifest.settings || []).some((s) => s.key === key && s.type === 'secret')) throw new PluginError(`no secret setting ${key}`, 400);
        return deps.secrets.get(p.id, key);
      },
      storage: Object.freeze({
        get: async (key) => { need('storage'); return (store ||= deps.storage(p.id)).get(key); },
        set: async (key, value) => { need('storage'); return (store ||= deps.storage(p.id)).set(key, value); },
        delete: async (key) => { need('storage'); return (store ||= deps.storage(p.id)).delete(key); },
        list: async () => { need('storage'); return (store ||= deps.storage(p.id)).list(); },
      }),
      inbox: Object.freeze({
        add: async ({ title, text = '', body = '', level = 'info', item = null, key = null } = {}) => {
          need('inbox');
          if (typeof title !== 'string' || !title.trim()) throw new PluginError('inbox.add: title is required');
          return deps.inbox({ plugin: p.id, pluginName: p.manifest.name, title: title.slice(0, 200), text: String(text).slice(0, 2000), body: String(body).slice(0, 8000), level: ['info', 'warn', 'error'].includes(level) ? level : 'info', item: item == null ? null : String(item).slice(0, 300), key: key == null ? null : String(key).slice(0, 200) });
        },
      }),
      push: Object.freeze({
        notify: async ({ title, body = '', item = null } = {}) => {
          need('push');
          if (typeof title !== 'string' || !title.trim()) throw new PluginError('push.notify: title is required');
          return deps.push({ plugin: p.id, pluginName: p.manifest.name, title: title.slice(0, 120), body: String(body).slice(0, 200), item: item == null ? null : String(item).slice(0, 300) });
        },
      }),
      hermes: Object.freeze({
        connected: () => !!deps.hermes.connected(),
        // A chat in New Task, prefilled; it starts only when the user sends it (no agent run on outside content).
        chat: async ({ title, text }) => {
          need('hermes.chat');
          if (typeof text !== 'string' || !text.trim()) throw new PluginError('hermes.chat: text is required');
          return deps.hermes.chat({ title: title ? String(title).slice(0, 120) : undefined, text: text.slice(0, 100_000) });
        },
        rpc: async (companion, method, params = {}, { timeoutMs = 60_000 } = {}) => {
          need(`hermes.rpc:${companion}`);
          if (!RPC_METHOD_RE.test(String(method))) throw new PluginError(`invalid RPC method ${method}`);
          return deps.hermes.call(`plugin.${companion}.${method}`, params, Math.max(1000, Math.min(timeoutMs, 600_000)));
        },
      }),
      emit: (type, ids) => { if (['items', 'item', 'status'].includes(type)) emit(p, type, Array.isArray(ids) ? ids : ids != null ? [ids] : undefined); },
      status: (state, message = null) => {
        if (!['ok', 'setup', 'error'].includes(state)) throw new PluginError(`unknown status ${state}`);
        if (p.running) setState(p, state, message ? String(message).slice(0, 500) : null);
      },
      every: (ms, fn) => track(timers.setInterval(guarded(fn, 'every'), Math.max(1000, ms)), timers.clearInterval),
      after: (ms, fn) => track(timers.setTimeout(guarded(fn, 'after'), Math.max(0, ms)), timers.clearTimeout),
      log: Object.freeze({ info: ctxLog('info'), warn: ctxLog('warn'), error: ctxLog('error') }),
    });
  }

  // ---------- lifecycle ----------
  async function start(p) {
    if (p.running) return;
    if (!entryOf(p.id).enabled) { setState(p, 'off'); return; }
    if (p.loadError || !p.def) { setState(p, 'error', p.loadError || 'not loaded'); return; }
    const missing = missingCaps(p);
    if (missing.length) { setState(p, 'consent', `needs consent: ${missing.join(', ')}`); return; }
    p.ctx = makeCtx(p);
    p.running = true;
    p.state = 'starting';
    try {
      if (p.def.start) await withTimeout(p.def.start(p.ctx), hookMs, `${p.id}.start`, timers);
      if (p.state === 'starting') setState(p, 'ok');
    } catch (err) {
      log('error', p.id, `start failed: ${err?.message || err}`);
      await stop(p);
      setState(p, 'error', `start failed: ${err?.message || err}`);
    }
  }

  async function stop(p) {
    for (const h of p.timers) h.clear(h.t);
    p.timers.clear();
    if (!p.running) return;
    p.running = false;
    try { if (p.def?.stop) await withTimeout(p.def.stop(p.ctx), hookMs, `${p.id}.stop`, timers); } catch (err) { log('warn', p.id, `stop failed: ${err?.message || err}`); }
    for (const [tok, a] of approvals) if (a.plugin === p.id) approvals.delete(tok);
  }

  /** Calls a plugin hook; a crash is the plugin's, never the host's: logged and answered with 502. */
  async function call(p, what, fn, ms = hookMs) {
    try {
      return await withTimeout(fn(), ms, `${p.id}.${what}`, timers);
    } catch (err) {
      if (isClientError(err)) throw fail(err.message, err.status);
      if (err?.status === 504) { log('error', p.id, err.message); throw err; }
      log('error', p.id, `${what} failed: ${err?.stack || err?.message || err}`);
      throw fail(`Plugin ${p.id}: ${what} failed: ${err?.message || err}`, 502);
    }
  }

  function running(id) {
    const p = reg.get(id);
    if (!p || !visible(p)) throw fail('plugin not found', 404);
    if (!entryOf(id).enabled) throw fail('plugin is not enabled', 404);
    if (p.state === 'consent') throw fail(p.message || 'plugin needs consent', 409);
    if (!p.running) throw fail(p.message || 'plugin is not running', 503);
    return p;
  }

  // ---------- settings ----------
  async function update(id, body, actor) {
    const p = reg.get(id);
    if (!p || !visible(p)) throw fail('plugin not found', 404);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('body must be a JSON object');
    const e = entryOf(id);
    const defs = new Map((p.manifest.settings || []).map((s) => [s.key, s]));
    let settingsChanged = false;
    if (body.settings != null) {
      if (typeof body.settings !== 'object' || Array.isArray(body.settings)) throw fail('settings must be an object');
      const next = { ...e.settings };
      for (const [k, v] of Object.entries(body.settings)) {
        const def = defs.get(k);
        if (!def) throw fail(`unknown setting ${k}`);
        if (def.type === 'secret') throw fail(`setting ${k} is a secret: send it under "secrets"`);
        next[k] = v === null ? undefined : cleanValue(def, v);
      }
      settingsChanged = stableStringify(next) !== stableStringify(e.settings);
      e.settings = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined));
    }
    if (body.secrets != null) {
      if (typeof body.secrets !== 'object' || Array.isArray(body.secrets)) throw fail('secrets must be an object');
      for (const [k, v] of Object.entries(body.secrets)) {
        if (defs.get(k)?.type !== 'secret') throw fail(`unknown secret ${k}`);
        if (v !== null && (typeof v !== 'string' || !v || v.length > 4096)) throw fail(`secret ${k} must be a non-empty string or null`);
      }
      for (const [k, v] of Object.entries(body.secrets)) deps.secrets.set(id, k, v);
      if (Object.keys(body.secrets).length) settingsChanged = true;
    }
    if (body.consent != null && (!Array.isArray(body.consent) || body.consent.some((c) => typeof c !== 'string'))) throw fail('consent must be a list of capabilities');
    const consent = body.consent || null;
    // Consent covers what the manifest asks for, nothing more.
    if (consent) e.granted = p.manifest.capabilities.filter((c) => consent.includes(c) || e.granted.includes(c));
    if (body.enabled === true) {
      const missing = p.manifest.capabilities.filter((c) => !e.granted.includes(c));
      if (missing.length) throw fail(`switching ${p.manifest.name} on needs consent to: ${missing.join(', ')}`, 409, { needsConsent: missing });
      if (p.loadError) throw fail(`plugin could not be loaded: ${p.loadError}`, 409);
    }
    const wasEnabled = e.enabled;
    if (typeof body.enabled === 'boolean') e.enabled = body.enabled;
    save();
    log('info', id, `settings updated by ${actor || 'unknown'}${typeof body.enabled === 'boolean' ? ` (enabled: ${body.enabled})` : ''}`);
    if (!e.enabled) { await stop(p); setState(p, 'off'); }
    else if (!wasEnabled || !p.running) await start(p);
    else if (settingsChanged) {
      if (p.def.settingsChanged) await call(p, 'settingsChanged', () => p.def.settingsChanged(p.ctx, settingsOf(p))).catch(() => {});
      else { await stop(p); await start(p); }
    }
    broadcastList();
    return info(p);
  }

  // ---------- views, moves, actions ----------
  function checkView(p, v, kind, tab) {
    if (!v || typeof v !== 'object' || v.kind !== kind) throw fail(`Plugin ${p.id}: ${kind} returned no ${kind} view`, 502);
    if (kind === 'board') {
      if ((v.columns != null && !Array.isArray(v.columns)) || !Array.isArray(v.cards) || v.cards.length > 5000) throw fail(`Plugin ${p.id}: invalid board view`, 502);
      // Columns: the view's own, else the manifest tab's, else the board's (which move freely, like the board).
      const own = v.columns?.length ? v.columns : p.manifest.tabs.find((t) => t.id === tab)?.columns;
      if (!own?.length) return { ...v, viewVersion: v.viewVersion || VIEW_VERSION, columns: BOARD_COLUMNS.map((c) => ({ ...c })), boardColumns: true, moves: v.moves || Object.fromEntries(BOARD_COLUMNS.map((c) => [c.id, '*'])) };
      return { ...v, viewVersion: v.viewVersion || VIEW_VERSION, columns: own };
    }
    if (kind === 'detail' && !Array.isArray(v.sections)) throw fail(`Plugin ${p.id}: invalid detail view`, 502);
    return { ...v, viewVersion: v.viewVersion || VIEW_VERSION };
  }
  const tabOf = (p, tab) => {
    if (!p.manifest.tabs.some((t) => t.id === tab)) throw fail('tab not found', 404);
    return tab;
  };
  function cleanInput(input) {
    if (input == null) return {};
    if (typeof input !== 'object' || Array.isArray(input)) throw fail('input must be an object');
    if (JSON.stringify(input).length > MAX_INPUT_CHARS) throw fail('input too large', 413);
    return input;
  }

  async function board(id, tab, lang) {
    const p = running(id);
    tabOf(p, tab);
    if (!p.def.board) throw fail('this plugin has no board', 404);
    return checkView(p, await call(p, 'board', () => p.def.board(p.ctx, { tab, lang })), 'board', tab);
  }

  async function detail(id, item, lang) {
    const p = running(id);
    if (!p.def.detail) throw fail('this plugin has no detail view', 404);
    return checkView(p, await call(p, 'detail', () => p.def.detail(p.ctx, { item, lang })), 'detail');
  }

  async function move(id, item, to, lang) {
    const p = running(id);
    if (typeof to !== 'string' || !ID_RE.test(to)) throw fail('to must be a column id');
    if (!p.def.move) throw fail('cards of this plugin cannot be moved', 405);
    await call(p, 'move', () => p.def.move(p.ctx, { item, to, lang }));
    emit(p, 'items', [item]);
    return { ok: true };
  }

  function audit(p, { item, action, summary, actor, ok, error }) {
    try { deps.audit({ plugin: p.id, pluginName: p.manifest.name, item, action, summary, actor, ok, error: error || null }); } catch (err) { log('error', p.id, `audit failed: ${err.message}`); }
  }

  async function action(id, item, name, body, actor, lang) {
    const p = running(id);
    const a = Object.hasOwn(p.def.actions, name) ? p.def.actions[name] : null;
    if (!a) throw fail('action not found', 404);
    const input = cleanInput(body?.input);
    const effect = a.effect || 'none';
    if (effect !== 'external') {
      if (body?.approval) throw fail('this action needs no approval');
      const r = await call(p, `action ${name}`, () => a.run(p.ctx, { item, input, actor, lang }), actionMs);
      emit(p, 'items', [item]);
      return result(p, item, r, lang);
    }
    // External: (1) prepare says exactly what would happen and a token comes back; (2) the client confirms
    // and returns with the token; (3) the token is checked and used up, prepare runs again and must hash the
    // same (same item revision, same content); then run.
    let ap = null;
    if (body?.approval) {
      const tok = String(body.approval);
      ap = approvals.get(tok);
      if (!ap || ap.plugin !== p.id || ap.item !== item || ap.action !== name) throw fail('approval is not valid for this action', 409);
      approvals.delete(tok); // one try per approval, also when it fails below
      if (ap.expiresAt <= now()) throw fail('approval expired, confirm again', 409);
    }
    const prepared = await call(p, `action ${name} (prepare)`, () => a.prepare(p.ctx, { item, input, actor, lang }), actionMs);
    if (!prepared || typeof prepared.summary !== 'string') throw fail(`Plugin ${p.id}: prepare() returned no summary`, 502);
    const hash = deps.hash(stableStringify({ plugin: p.id, item, action: name, revision: prepared.revision ?? null, content: prepared.content ?? null }));
    if (!ap) {
      for (const [tok, x] of approvals) if (x.expiresAt <= now()) approvals.delete(tok);
      const token = deps.token();
      const expiresAt = now() + APPROVAL_TTL_MS;
      approvals.set(token, { plugin: p.id, item, action: name, hash, expiresAt });
      return { status: 200, body: { ok: false, needsApproval: true, approval: { token, summary: prepared.summary.slice(0, 500), ...(prepared.details ? { details: String(prepared.details).slice(0, 4000) } : {}), hash, expiresAt } } };
    }
    if (ap.hash !== hash) throw fail('the item changed since it was approved, confirm again', 409);
    let r;
    try {
      r = await call(p, `action ${name}`, () => a.run(p.ctx, { item, input, actor, prepared, lang }), actionMs);
    } catch (err) {
      audit(p, { item, action: name, summary: prepared.summary, actor, ok: false, error: err.message });
      throw err;
    }
    audit(p, { item, action: name, summary: prepared.summary, actor, ok: true });
    emit(p, 'items', [item]);
    return result(p, item, r, lang);
  }

  async function result(p, item, r, lang) {
    const out = { ok: true };
    if (r && typeof r === 'object') {
      if (typeof r.message === 'string') out.message = r.message.slice(0, 300);
      if (r.chat?.sessionId) out.chat = { sessionId: String(r.chat.sessionId) };
    }
    if (item != null && p.def.detail) {
      try { out.view = checkView(p, await withTimeout(p.def.detail(p.ctx, { item, lang }), hookMs, `${p.id}.detail`, timers), 'detail'); } catch { /* the client refetches */ }
    }
    return { status: 200, body: out };
  }

  async function tabAction(id, tab, name, body, actor, lang) {
    const p = running(id);
    tabOf(p, tab);
    const a = Object.hasOwn(p.def.tabActions, name) ? p.def.tabActions[name] : null;
    if (!a) throw fail('action not found', 404);
    const r = await call(p, `tab action ${name}`, () => a.run(p.ctx, { tab, input: cleanInput(body?.input), actor, lang }), actionMs);
    emit(p, 'items');
    const out = { ok: true };
    if (typeof r?.message === 'string') out.message = r.message.slice(0, 300);
    if (r?.chat?.sessionId) out.chat = { sessionId: String(r.chat.sessionId) };
    return { status: 200, body: out };
  }

  // ---------- registry: install, update, remove, reload ----------
  /** Registers a plugin; one with the same id is stopped and replaced (its config stays unless `fresh`). */
  async function add(l, { fresh = false } = {}) {
    const id = l?.manifest?.id;
    if (!ID_RE.test(id || '')) throw fail('invalid plugin id');
    const old = reg.get(id);
    if (old) await stop(old);
    if (fresh) { config.plugins[id] = { enabled: false, granted: [], settings: {} }; save(); }
    const p = record(l);
    reg.set(id, p);
    if (visible(p)) await start(p);
    broadcastList();
    return info(p);
  }

  /** Stops and unregisters a plugin and drops its config entry (secrets and files are the host's). */
  async function remove(id) {
    const p = reg.get(id);
    if (!p) return false;
    await stop(p);
    reg.delete(id);
    logs.delete(id);
    if (config.plugins[id]) { delete config.plugins[id]; save(); }
    broadcastList();
    return true;
  }

  async function reload(id, actor) {
    const p = reg.get(id);
    if (!p || !visible(p)) throw fail('plugin not found', 404);
    await stop(p);
    if (deps.reload) {
      let l;
      try { l = await deps.reload(id); } catch (err) { l = { manifest: p.manifest, error: err?.message || String(err) }; }
      if (l) {
        if (l.manifest?.id === id) p.manifest = l.manifest;
        p.def = l.definition || null;
        p.loadError = l.manifest?.id === id ? l.error || null : `reload returned plugin ${l.manifest?.id}`;
        if (l.installed !== undefined) p.installed = l.installed || null;
      }
    }
    log('info', id, `reloaded by ${actor || 'unknown'}`);
    if (p.loadError) remember('error', id, `could not load: ${p.loadError}`);
    await start(p);
    broadcastList();
    return info(p);
  }

  // ---------- routes ----------
  const seg = (s) => {
    let v;
    try { v = decodeURIComponent(s); } catch { throw fail('bad path'); }
    if (!v || v.length > 300 || /[\u0000-\u001f]/.test(v)) throw fail('bad path');
    return v;
  };

  /**
   * GET  /api/plugins                                     catalog
   * PUT  /api/plugins/:id                                 enable/disable, consent, settings, secrets
   * GET  /api/plugins/:id/logs                            the plugin's last log lines
   * POST /api/plugins/:id/reload                          stop, load again (host), start when enabled
   * GET  /api/plugins/:id/tabs/:tab[?v=<viewVersion>]     board view
   * POST /api/plugins/:id/tabs/:tab/actions/:action       tab action
   * GET  /api/plugins/:id/items/:item                     detail view
   * POST /api/plugins/:id/items/:item/move                { to }
   * POST /api/plugins/:id/items/:item/actions/:action     { input, approval? }
   * @param {string} method
   * @param {string} path
   * @param {any} body
   * @param {{ actor?: string | null, query?: URLSearchParams | null }} [opts]
   * @returns {Promise<{ status: number, body: any }>}
   */
  async function handle(method, path, body, { actor = null, query = null } = {}) {
    try {
      const v = Number(query?.get?.('v') || 0);
      if (v && v < VIEW_VERSION) throw fail(`this app understands plugin views up to version ${v}, the backend sends ${VIEW_VERSION}: update the app`, 426);
      // Views are rendered in the client's language (plugins get `lang`; texts they do not know stay English).
      const lang = query?.get?.('lang') === 'de' ? 'de' : 'en';
      let m;
      if (path === '/api/plugins' && method === 'GET') return { status: 200, body: { plugins: [...reg.values()].filter(visible).map(info), viewVersion: VIEW_VERSION, enabled: true } };
      if ((m = path.match(/^\/api\/plugins\/([^/]+)$/))) {
        const id = seg(m[1]);
        if (method === 'GET') { const p = reg.get(id); if (!p || !visible(p)) throw fail('plugin not found', 404); return { status: 200, body: info(p) }; }
        if (method === 'PUT') return { status: 200, body: await update(id, body, actor) };
      }
      if ((m = path.match(/^\/api\/plugins\/([^/]+)\/logs$/)) && method === 'GET') {
        const id = seg(m[1]);
        const p = reg.get(id);
        if (!p || !visible(p)) throw fail('plugin not found', 404);
        return { status: 200, body: { logs: (logs.get(id) || []).map((e) => ({ ...e })) } };
      }
      if ((m = path.match(/^\/api\/plugins\/([^/]+)\/reload$/)) && method === 'POST') return { status: 200, body: await reload(seg(m[1]), actor) };
      if ((m = path.match(/^\/api\/plugins\/([^/]+)\/tabs\/([^/]+)$/)) && method === 'GET') return { status: 200, body: await board(seg(m[1]), seg(m[2]), lang) };
      if ((m = path.match(/^\/api\/plugins\/([^/]+)\/tabs\/([^/]+)\/actions\/([^/]+)$/)) && method === 'POST') return await tabAction(seg(m[1]), seg(m[2]), seg(m[3]), body, actor, lang);
      if ((m = path.match(/^\/api\/plugins\/([^/]+)\/items\/([^/]+)$/)) && method === 'GET') return { status: 200, body: await detail(seg(m[1]), seg(m[2]), lang) };
      if ((m = path.match(/^\/api\/plugins\/([^/]+)\/items\/([^/]+)\/move$/)) && method === 'POST') return { status: 200, body: await move(seg(m[1]), seg(m[2]), body?.to, lang) };
      if ((m = path.match(/^\/api\/plugins\/([^/]+)\/items\/([^/]+)\/actions\/([^/]+)$/)) && method === 'POST') return await action(seg(m[1]), seg(m[2]), seg(m[3]), body, actor, lang);
      return { status: 404, body: { error: 'not found' } };
    } catch (err) {
      let status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
      // Clients treat 401/403 as "this device is not authorized" (and drop to pairing): a refusal by a
      // plugin or the approval check (capability not granted, approval invalid or expired) is a 409.
      if (status === 401 || status === 403) status = 409;
      return { status, body: { error: err.message, ...(err.extra || {}) } };
    }
  }

  return {
    handle,
    list: () => [...reg.values()].filter(visible).map(info),
    async startAll() { for (const p of reg.values()) if (visible(p)) await start(p); },
    async stopAll() { for (const p of reg.values()) await stop(p); },
    /** For tests and the demo: the live entry of a plugin. */
    get: (id) => reg.get(id) || null,
    /** The catalog entry of one plugin, also a hidden one (null when unknown). */
    info: (id) => (reg.has(id) ? info(reg.get(id)) : null),
    add,
    remove,
    reload: (id, actor) => reload(id, actor),
    /** A line in the plugin's log (and the host's): install, update, remove. */
    log,
  };
}
