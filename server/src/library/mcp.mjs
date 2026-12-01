// MCP server configs in three formats, one model in between:
//
//   Hermes  config.yaml   mcp_servers.<name>: { command, args, env, url, headers, transport: sse, enabled, tools: { include, exclude } }
//   Claude  .claude.json  mcpServers.<name>:  { type: stdio|http|sse, command, args, env, url, headers }
//   Codex   config.toml   [mcp_servers.<name>] command, args, env, cwd, url, http_headers, enabled, enabled_tools, disabled_tools
//
// The model: { name, transport, command, args, env, cwd, url, headers, enabled, tools: { include, exclude }, extra }.
// `extra` keeps format-specific keys (timeouts, auth, …) for writes back to the same format.
//
// Writes change one server only: YAML through `yaml`'s document API (comments and the rest of the file stay),
// JSON by replacing the one key, TOML by replacing the server's own [mcp_servers.<name>…] sections in the text
// (checked by parsing the result: everything else must be unchanged). Every write is atomic and keeps a .bak.
//
// Secrets: env and header values, secret-looking args and URL query values never leave the server; views
// carry key names and masks (see view()). Updates merge masked values back from the stored config.

import fs from 'node:fs';
import YAML from 'yaml';
import * as TOML from 'smol-toml';
import { sha256, writeAtomic } from './fsutil.mjs';

export const MASK = '••••••';
const SECRET_KEY = /token|secret|passw|pwd|api[-_]?key|apikey|auth|bearer|credential|private|session|cookie|signature|^key$|[-_]key$/i;
const TOKEN_LIKE = /^(sk|pk|rk|ghp|gho|ghu|ghs|github_pat|glpat|xox[abpr]|AKIA|AIza|ya29|eyJ)[-_.A-Za-z0-9]{8,}$|^[A-Za-z0-9_-]{32,}$|^[a-f0-9]{32,}$/;
const ENV_REF = /^\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}$/;

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
const strMap = (x) => Object.fromEntries(Object.entries(obj(x)).filter(([k]) => k).map(([k, v]) => [k, v == null ? '' : String(v)]));
const strList = (x) => (Array.isArray(x) ? x.map((v) => String(v)) : []);
const list = (x) => (Array.isArray(x) ? x.map(String) : undefined);
const boolish = (v, d) => (v == null ? d : typeof v === 'boolean' ? v : !/^(0|false|no|off)$/i.test(String(v).trim()));

// ---------- format → model ----------
function fromHermes(name, c) {
  c = obj(c);
  const { command, args, env, url, headers, transport, enabled, disabled, tools, cwd, ...extra } = c;
  const { include, exclude, ...toolsExtra } = obj(tools);
  if (Object.keys(toolsExtra).length) extra.tools = toolsExtra;
  return {
    name,
    transport: url ? (transport === 'sse' ? 'sse' : 'http') : 'stdio',
    command: command != null ? String(command) : null,
    args: strList(args),
    env: strMap(env),
    cwd: cwd != null ? String(cwd) : null,
    url: url != null ? String(url) : null,
    headers: strMap(headers),
    enabled: boolish(enabled, true) && !boolish(disabled, false),
    tools: { include: list(include), exclude: list(exclude) },
    extra,
  };
}
function fromClaude(name, c, enabled = true) {
  c = obj(c);
  const { type, command, args, env, url, headers, cwd, ...extra } = c;
  return {
    name,
    transport: type === 'sse' ? 'sse' : type === 'http' || type === 'streamable-http' || (url && !command) ? 'http' : 'stdio',
    command: command != null ? String(command) : null,
    args: strList(args),
    env: strMap(env),
    cwd: cwd != null ? String(cwd) : null,
    url: url != null ? String(url) : null,
    headers: strMap(headers),
    enabled,
    tools: {},
    extra,
  };
}
function fromCodex(name, c) {
  c = obj(c);
  const { command, args, env, cwd, url, http_headers: headers, enabled, enabled_tools: include, disabled_tools: exclude, ...extra } = c;
  return {
    name,
    transport: url ? 'http' : 'stdio',
    command: command != null ? String(command) : null,
    args: strList(args),
    env: strMap(env),
    cwd: cwd != null ? String(cwd) : null,
    url: url != null ? String(url) : null,
    headers: strMap(headers),
    enabled: boolish(enabled, true),
    tools: { include: list(include), exclude: list(exclude) },
    extra,
  };
}

// ---------- model → format (extra only when it came from the same format) ----------
const nonEmpty = (o) => (Object.keys(o || {}).length ? o : undefined);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

export function toHermes(m, { extra = {} } = {}) {
  const tools = clean({ ...obj(extra.tools), include: m.tools?.include, exclude: m.tools?.exclude });
  const { tools: _t, ...rest } = extra;
  return clean({
    ...(m.transport === 'stdio' ? { command: m.command, args: m.args?.length ? m.args : undefined, env: nonEmpty(m.env), cwd: m.cwd || undefined } : { url: m.url, headers: nonEmpty(m.headers), transport: m.transport === 'sse' ? 'sse' : undefined }),
    ...rest,
    enabled: m.enabled === false ? false : undefined,
    tools: nonEmpty(tools),
  });
}
export function toClaude(m, { extra = {} } = {}) {
  return clean({
    type: m.transport,
    ...(m.transport === 'stdio' ? { command: m.command, args: m.args || [], env: m.env || {} } : { url: m.url, headers: nonEmpty(m.headers) }),
    ...(m.cwd ? { cwd: m.cwd } : {}),
    ...extra,
  });
}
export function toCodex(m, { extra = {} } = {}) {
  return clean({
    ...(m.transport === 'stdio' ? { command: m.command, args: m.args?.length ? m.args : undefined, env: nonEmpty(m.env), cwd: m.cwd || undefined } : { url: m.url, http_headers: nonEmpty(m.headers) }),
    ...extra,
    enabled: m.enabled === false ? false : undefined,
    enabled_tools: m.tools?.include,
    disabled_tools: m.tools?.exclude,
  });
}

// ---------- reading ----------
function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } }

/** The servers of a target as models (Claude: plus the ones parked in `stash` while disabled). */
export function readServers(target, stash = {}) {
  const text = readText(target.mcpFile);
  const out = {};
  if (target.mcpFormat === 'hermes-yaml') {
    const data = text ? YAML.parse(text) : null;
    for (const [n, c] of Object.entries(obj(data?.mcp_servers))) out[n] = fromHermes(n, c);
  } else if (target.mcpFormat === 'claude-json') {
    const data = text ? JSON.parse(text) : null;
    for (const [n, c] of Object.entries(obj(data?.mcpServers))) out[n] = fromClaude(n, c, true);
    for (const [n, c] of Object.entries(obj(stash))) if (!out[n]) out[n] = fromClaude(n, c, false);
  } else if (target.mcpFormat === 'codex-toml') {
    const data = text ? TOML.parse(text) : null;
    for (const [n, c] of Object.entries(obj(data?.mcp_servers))) out[n] = fromCodex(n, c);
  }
  return out;
}

/** The format's own entry for a model (the stash keeps Claude entries in their own format). */
export const toFormat = (format, m, extra) => (format === 'hermes-yaml' ? toHermes(m, { extra }) : format === 'codex-toml' ? toCodex(m, { extra }) : toClaude(m, { extra }));
const FORMAT_OF = { hermes: 'hermes-yaml', claude: 'claude-json', codex: 'codex-toml' };

/**
 * Model for writing to `target`: the format-specific `extra` is kept only when `from` (the target the
 * model was read from) has the same format.
 */
export const extraFor = (target, model, fromTarget) => (fromTarget && fromTarget.mcpFormat === target.mcpFormat ? model.extra || {} : {});

// ---------- writing one server ----------
const YAML_OPTS = { lineWidth: 0 };

/** Hermes config.yaml: sets (or with `entry` null removes) mcp_servers.<name>; comments elsewhere stay. */
export function writeHermesServer(file, name, entry) {
  const text = readText(file) ?? '';
  const doc = YAML.parseDocument(text, { keepSourceTokens: true });
  if (doc.errors.length) throw bad(`config.yaml does not parse: ${doc.errors[0].message}`, 409);
  if (entry == null) {
    if (!doc.hasIn(['mcp_servers', name])) return null;
    doc.deleteIn(['mcp_servers', name]);
  } else {
    const node = doc.getIn(['mcp_servers', name], true);
    if (YAML.isMap(node)) {
      // Key by key: comments on the server's own lines survive an edit.
      for (const key of node.items.map((p) => String(p.key?.value ?? p.key))) if (!(key in entry)) node.delete(key);
      for (const [k, v] of Object.entries(entry)) {
        const cur = node.get(k, true);
        if (JSON.stringify(YAML.isNode(cur) ? cur.toJSON() : cur) !== JSON.stringify(v)) node.set(k, doc.createNode(v));
      }
    } else {
      if (!YAML.isMap(doc.get('mcp_servers', true))) doc.set('mcp_servers', doc.createNode({}));
      doc.setIn(['mcp_servers', name], doc.createNode(entry));
    }
  }
  return writeAtomic(file, doc.toString(YAML_OPTS));
}

/** Claude .claude.json: replaces mcpServers.<name> only; indentation and every other key stay. */
export function writeClaudeServer(file, name, entry) {
  const text = readText(file);
  let data = {};
  if (text != null && text.trim()) { try { data = JSON.parse(text); } catch { throw bad(`${file.split('/').pop()} is not valid JSON, not changed`, 409); } }
  const indent = text?.match(/^\{\n([ \t]+)"/)?.[1] ?? 2;
  const servers = obj(data.mcpServers);
  if (entry == null) {
    if (!(name in servers)) return null;
    delete servers[name];
  } else servers[name] = entry;
  data.mcpServers = servers;
  return writeAtomic(file, `${JSON.stringify(data, null, indent)}${text == null || text.endsWith('\n') ? '\n' : ''}`, { mode: text == null ? 0o600 : undefined });
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Codex config.toml: replaces the server's [mcp_servers.<name>] (and sub-) sections; the rest of the text stays. */
export function writeCodexServer(file, name, entry) {
  const text = readText(file) ?? '';
  let before;
  try { before = TOML.parse(text); } catch (err) { throw bad(`config.toml does not parse: ${err.message}`, 409); }
  if (entry == null && !obj(before.mcp_servers)[name]) return null;
  const names = [name, JSON.stringify(name), `'${name}'`].map(escapeRe).join('|');
  const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${names})\\s*(?:\\.[^\\]]*)?\\]\\s*(?:#.*)?$`);
  const anyHeader = /^\s*\[\[?[^\]]+\]\]?\s*(?:#.*)?$/;
  const lines = text.split('\n');
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    if (anyHeader.test(line)) skipping = header.test(line);
    if (!skipping) kept.push(line);
  }
  let out = kept.join('\n').replace(/\n{3,}$/, '\n\n');
  if (entry != null) {
    const section = TOML.stringify({ mcp_servers: { [name]: entry } }).replace(/^\[mcp_servers\]\n+/m, '').trim();
    out = `${out.replace(/\s*$/, '')}${out.trim() ? '\n\n' : ''}${section}\n`;
  }
  // The check: the server is what we wanted, nothing else moved (an inline mcp_servers table would fail here).
  let after;
  try { after = TOML.parse(out); } catch (err) { throw bad(`config.toml would not parse after the change (${err.message}); edit it by hand`, 409); }
  const strip = (d) => { const c = structuredClone(d); if (c.mcp_servers) delete c.mcp_servers[name]; if (c.mcp_servers && !Object.keys(c.mcp_servers).length) delete c.mcp_servers; return JSON.stringify(c); };
  if (strip(before) !== strip(after) || JSON.stringify(obj(after.mcp_servers)[name] ?? null) !== JSON.stringify(entry ?? null)) {
    throw bad('config.toml defines this server in a way that cannot be changed safely (inline table?); edit it by hand', 409);
  }
  return writeAtomic(file, out);
}

/** Writes (entry) or removes (null) one server in the target's own format. Returns the undo record or null. */
export function writeServer(target, name, entry) {
  if (target.mcpFormat === 'hermes-yaml') return writeHermesServer(target.mcpFile, name, entry);
  if (target.mcpFormat === 'claude-json') return writeClaudeServer(target.mcpFile, name, entry);
  if (target.mcpFormat === 'codex-toml') return writeCodexServer(target.mcpFile, name, entry);
  throw bad(`unknown format ${target.mcpFormat}`);
}

// ---------- hashes (drift) ----------
const sorted = (o) => Object.fromEntries(Object.entries(o || {}).sort(([a], [b]) => a.localeCompare(b)));
/** What makes two copies "the same" across formats: transport, command, args, env, cwd, url, headers (not enabled, not tool filters). */
export function portable(m) {
  return { transport: m.transport, command: m.command || null, args: m.args || [], env: sorted(m.env), cwd: m.cwd || null, url: m.url || null, headers: sorted(m.headers) };
}
export const mcpHash = (m) => sha256(JSON.stringify(portable(m)));

// ---------- views (no secrets) ----------
const isSecretArg = (a, prev) => {
  if (prev && /^--?[A-Za-z0-9-]+$/.test(prev) && SECRET_KEY.test(prev)) return true;
  const kv = a.match(/^(--?)?([A-Za-z0-9_.-]+)=(.+)$/);
  if (kv && SECRET_KEY.test(kv[2])) return true;
  return TOKEN_LIKE.test(a);
};
/** Args with secret-looking values masked: `--token X` → `--token ••••••`, `KEY=v` → `KEY=••••••`. */
export function maskArgs(args = []) {
  return args.map((a, i) => {
    if (!isSecretArg(a, args[i - 1])) return a;
    const kv = a.match(/^((?:--?)?[A-Za-z0-9_.-]+=)(.+)$/);
    return kv && SECRET_KEY.test(kv[1]) ? `${kv[1]}${MASK}` : MASK;
  });
}
export function maskUrl(url) {
  if (!url) return url;
  try {
    const u = new URL(url);
    if (u.password) u.password = MASK;
    for (const [k, v] of u.searchParams) if (v && (SECRET_KEY.test(k) || TOKEN_LIKE.test(v))) u.searchParams.set(k, MASK);
    return u.toString().replace(new RegExp(encodeURIComponent(MASK), 'g'), MASK);
  } catch { return url; }
}
const keyView = (o) => Object.entries(o || {}).map(([key, v]) => ({ key, set: v !== '', ref: v.match(ENV_REF)?.[1] ?? null }));

/** What the client sees of a server: key names and masks, never a secret value. */
export function view(m) {
  return {
    name: m.name, transport: m.transport, command: m.command, args: maskArgs(m.args), cwd: m.cwd,
    url: maskUrl(m.url), env: keyView(m.env), headers: keyView(m.headers), enabled: m.enabled,
    tools: { include: m.tools?.include ?? null, exclude: m.tools?.exclude ?? null },
  };
}

/**
 * A model from client input, with the stored model `prev` for the values the client never saw.
 * input: { transport, command, args, cwd, url, env: [{ key, value? }], headers: [{ key, value? }], tools, enabled }
 * A pair without `value` keeps the stored value (write-only fields); `value: ''` clears it.
 */
export function fromInput(name, input, prev = null) {
  const i = obj(input);
  const transport = ['stdio', 'http', 'sse'].includes(i.transport) ? i.transport : i.url ? 'http' : 'stdio';
  const pairs = (rows, old) => {
    const out = {};
    for (const r of Array.isArray(rows) ? rows : []) {
      const key = String(r?.key ?? '').trim();
      if (!key) continue;
      if (!/^[A-Za-z0-9_.-]+$/.test(key)) throw bad(`invalid key: ${JSON.stringify(key)}`);
      if (r.value === undefined || r.value === null) {
        if (old?.[key] === undefined) throw bad(`no stored value for ${key}`);
        out[key] = old[key];
      } else out[key] = String(r.value);
    }
    return out;
  };
  // Masked args and URL parts come back as they were sent: take the stored value at that place.
  const args = strList(i.args).map((a, idx) => {
    if (!a.includes(MASK)) return a;
    const old = prev?.args?.[idx];
    if (old != null && maskArgs(prev.args)[idx] === a) return old;
    throw bad('a masked argument changed place; enter the value again');
  });
  let url = i.url != null ? String(i.url).trim() : null;
  if (url && url.includes(MASK)) {
    if (prev?.url && maskUrl(prev.url) === url) url = prev.url;
    else throw bad('the URL has masked parts that changed; enter it again');
  }
  const m = {
    name,
    transport,
    command: transport === 'stdio' ? String(i.command ?? '').trim() : null,
    args: transport === 'stdio' ? args : [],
    env: transport === 'stdio' ? pairs(i.env, prev?.env) : {},
    cwd: transport === 'stdio' && i.cwd ? String(i.cwd) : null,
    url: transport === 'stdio' ? null : url,
    headers: transport === 'stdio' ? {} : pairs(i.headers, prev?.headers),
    enabled: i.enabled !== false,
    tools: { include: list(i.tools?.include) ?? prev?.tools?.include, exclude: list(i.tools?.exclude) ?? prev?.tools?.exclude },
    extra: prev?.extra || {},
  };
  if (transport === 'stdio' && !m.command) throw bad('command is required');
  if (transport !== 'stdio') { try { const u = new URL(m.url); if (!/^https?:$/.test(u.protocol)) throw new Error(); } catch { throw bad('url must be an http(s) URL'); } }
  return m;
}

/**
 * Pasted config → models. Accepts Claude's { "mcpServers": { … } } (what most READMEs show), a bare
 * { name: config } map, a single config (with `fallbackName`), a `"name": { … }` fragment, Hermes YAML
 * (mcp_servers:) and Codex TOML ([mcp_servers.name]).
 */
export function parsePasted(text, fallbackName) {
  const s = String(text ?? '').trim();
  if (!s) throw bad('nothing pasted');
  if (s.length > 200_000) throw bad('pasted text too long');
  let data;
  if (/^\s*\[/.test(s) && /\[mcp_servers\./.test(s)) {
    try { data = TOML.parse(s); } catch (err) { throw bad(`TOML: ${err.message}`); }
    return Object.entries(obj(data.mcp_servers)).map(([n, c]) => fromCodex(n, c));
  }
  for (const candidate of [s, `{${s}}`]) {
    try { data = YAML.parse(candidate); if (data && typeof data === 'object') break; } catch { data = null; }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw bad('not a JSON, YAML or TOML MCP config');
  if (data.mcp_servers) return Object.entries(obj(data.mcp_servers)).map(([n, c]) => fromHermes(n, c));
  const map = data.mcpServers ?? data.servers ?? data['mcp-servers'] ?? data;
  const looksLikeServer = (c) => c && typeof c === 'object' && ('command' in c || 'url' in c || 'type' in c);
  if (looksLikeServer(map)) {
    if (!fallbackName) throw bad('a single server config: give it a name');
    return [fromClaude(fallbackName, map)];
  }
  const out = Object.entries(obj(map)).filter(([, c]) => looksLikeServer(c)).map(([n, c]) => fromClaude(n, c));
  if (!out.length) throw bad('no MCP server found in the pasted config');
  return out;
}

export { FORMAT_OF };
