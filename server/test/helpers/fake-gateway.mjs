// A stand-in for the Hermes gateway, shaped after its real contracts (hermes-agent: gateway/control_socket.py,
// tui_gateway/contracts/*): the control socket (`identify`, `session-ticket`, `rescan-profiles`) and the
// JSON-RPC WebSocket on /api/ws, whose session ticket binds a connection to one profile. Each profile has
// its own state.db (sessions get `cwd` and `project_id`, as in newer Hermes) and its own projects.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { fakeHermesSchema } from './server.mjs';

export async function fakeGateway(home, { multiplex = true, projects = true, profiles = true } = {}) {
  const opts = { multiplex };
  const served = new Set([home]);
  const tickets = new Map();
  const state = new Map(); // profile home -> { db, projects: [] }
  const calls = [];

  const profileHome = (name) => (name === 'default' ? home : path.join(home, 'profiles', name));
  const nameOf = (h) => (h === home ? 'default' : path.basename(h));
  async function of(h) {
    if (!state.has(h)) {
      const file = path.join(h, 'state.db');
      let db;
      if (fs.existsSync(file)) { const { DatabaseSync } = await import('node:sqlite'); db = new DatabaseSync(file); } else db = await fakeHermesSchema(file);
      const cols = db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);
      if (!cols.includes('cwd')) db.exec('ALTER TABLE sessions ADD COLUMN cwd TEXT; ALTER TABLE sessions ADD COLUMN project_id TEXT;');
      state.set(h, { db, projects: [] });
    }
    return state.get(h);
  }
  if (multiplex) for (const n of fs.existsSync(path.join(home, 'profiles')) ? fs.readdirSync(path.join(home, 'profiles')) : []) served.add(profileHome(n));

  // ---- JSON-RPC ----
  const err = (code, message) => Object.assign(new Error(message), { code });
  const methods = {
    'runtime.describe': (h) => ({ instance_id: 'fake', profile_id: h, authority_epoch: 1, capabilities: [], session_create: { sources: ['gui'], parameters: ['cwd', 'cwd_explicit', 'project_id', 'source', 'title', 'model', 'provider', 'request_id', 'client'] } }),
    'session.create': async (h, p) => {
      if (!p.cwd || !path.isAbsolute(p.cwd) || !fs.existsSync(p.cwd)) throw err(-32602, 'cwd: must be an absolute path to an existing directory');
      const { db, projects } = await of(h);
      if (p.project_id && !projects.some((x) => x.id === p.project_id)) throw err(-32602, 'unknown or archived project');
      const id = `s_${randomUUID().slice(0, 8)}`;
      const now = Date.now() / 1000;
      db.prepare('INSERT INTO sessions (id, source, title, started_at, last_activity_at, message_count, cwd, project_id) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
        .run(id, p.source || 'gui', p.title || null, now, now, p.cwd, p.project_id || null);
      return { session_id: id, stored_session_id: id, message_count: 0, messages: [], info: {} };
    },
    'session.resume': () => ({ running: false, prompts: [] }),
    'session.detach': () => ({}),
    'prompt.submit': async (h, p) => {
      const { db } = await of(h);
      const now = Date.now() / 1000;
      db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)').run(p.session_id, 'user', p.text, now);
      db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)').run(p.session_id, 'assistant', `Echo from ${nameOf(h)}: ${p.text}`, now + 0.1);
      db.prepare('UPDATE sessions SET message_count = message_count + 2, last_activity_at = ? WHERE id = ?').run(now + 0.1, p.session_id);
      return { status: 'accepted' };
    },
    'model.options': () => ({ providers: [] }),
    'projects.list': async (h) => { if (!projects) throw err(-32601, 'Method not found'); return { projects: (await of(h)).projects, active_id: null }; },
    'projects.create': async (h, p) => {
      const s = await of(h);
      if (s.projects.some((x) => x.primary_path === p.primary_path)) throw err(5063, 'a project already owns this folder');
      const project = { id: `p_${randomUUID().slice(0, 8)}`, slug: p.name.toLowerCase(), name: p.name, color: p.color || null, icon: null, primary_path: p.primary_path, archived: false, created_at: Date.now(), folders: (p.folders || []).map((f) => ({ path: f, is_primary: f === p.primary_path })) };
      s.projects.push(project);
      return { project };
    },
    'projects.update': async (h, p) => {
      const project = (await of(h)).projects.find((x) => x.id === p.id);
      if (!project) throw err(5062, 'unknown project');
      for (const k of ['name', 'color']) if (p[k] !== undefined) project[k] = p[k];
      return { project };
    },
    'projects.delete': async (h, p) => { const s = await of(h); s.projects = s.projects.filter((x) => x.id !== p.id); return { projects: s.projects, active_id: null }; },
    'profiles.list': () => {
      if (!profiles) throw err(-32601, 'Method not found');
      const names = ['default', ...(fs.existsSync(path.join(home, 'profiles')) ? fs.readdirSync(path.join(home, 'profiles')) : [])];
      return { profiles: names.map((n) => ({ name: n, path: profileHome(n), is_default: n === 'default', description: readMeta(n).description || '', has_avatar: fs.existsSync(path.join(profileHome(n), 'assets', 'avatar.png')) })) };
    },
    'profiles.create': async (_h, p) => {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(p.name || '')) throw err(4062, 'invalid profile name');
      const dir = profileHome(p.name);
      if (fs.existsSync(dir)) throw err(4062, 'profile exists');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SOUL.md'), 'You are Hermes.\n');
      if (p.description) writeMeta(p.name, { description: p.description });
      await of(dir);
      return { ok: true, name: p.name, path: dir, soul_written: false, model_set: false, mirrored: {}, warnings: [] };
    },
    'profiles.describe': (_h, p) => ({ name: p.name, description: readMeta(p.name).description || '', soul: fs.readFileSync(path.join(profileHome(p.name), 'SOUL.md'), 'utf8'), model: { provider: '', default: '' }, skills: [], toolsets: [], mcp_servers: [] }),
    'profiles.configure': (_h, p) => {
      const applied = {};
      if (typeof p.soul === 'string') { fs.writeFileSync(path.join(profileHome(p.name), 'SOUL.md'), p.soul); applied.soul = true; }
      if (typeof p.description === 'string') { writeMeta(p.name, { description: p.description }); applied.description = true; }
      return { ok: true, applied };
    },
    'profiles.set_asset': (_h, p) => {
      const file = path.join(profileHome(p.name), 'assets', 'avatar.png');
      if (p.clear) { fs.rmSync(file, { force: true }); return { ok: true }; }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(String(p.data).replace(/^data:[^,]+,/, ''), 'base64'));
      return { ok: true, asset: 'avatar' };
    },
    'profiles.get_asset': (_h, p) => {
      const file = path.join(profileHome(p.name), 'assets', 'avatar.png');
      return fs.existsSync(file) ? { found: true, mime: 'image/png', data: `data:image/png;base64,${fs.readFileSync(file).toString('base64')}` } : { found: false };
    },
  };
  const readMeta = (n) => { try { return JSON.parse(fs.readFileSync(path.join(profileHome(n), 'profile.json'), 'utf8')); } catch { return {}; } };
  const writeMeta = (n, patch) => fs.writeFileSync(path.join(profileHome(n), 'profile.json'), JSON.stringify({ ...readMeta(n), ...patch }));

  const httpServer = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has('hermes-gateway-v1') ? 'hermes-gateway-v1' : false) });
  const sockets = new Set();
  httpServer.on('upgrade', (req, socket, head) => {
    const protos = String(req.headers['sec-websocket-protocol'] || '').split(',').map((s) => s.trim());
    const ticket = protos.find((p) => p.startsWith('hermes-gateway-ticket.'))?.slice('hermes-gateway-ticket.'.length);
    const h = tickets.get(ticket);
    tickets.delete(ticket);
    if (req.url !== '/api/ws' || !h || req.headers.origin) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws);
      ws.on('close', () => sockets.delete(ws));
      ws.on('message', async (data) => {
        const msg = JSON.parse(String(data));
        calls.push({ profile: nameOf(h), method: msg.method, params: msg.params });
        try {
          const fn = methods[msg.method];
          if (!fn) throw err(-32601, 'Method not found');
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: await fn(h, msg.params || {}) }));
        } catch (e) {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: e.code ?? -32000, message: e.message } }));
        }
      });
    });
  });
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${httpServer.address().port}`;

  // ---- control socket ----
  const control = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl));
      let result;
      if (req.verb === 'identify') result = { instance_id: 'fake', api_origin: origin, served_profiles: [...served].map((p) => ({ profile_id: p, home: p })) };
      else if (req.verb === 'session-ticket') {
        if (!served.has(req.params.profile_id)) { sock.end(`${JSON.stringify({ ok: false, id: req.id, error: 'PermissionError: profile not served' })}\n`); return; }
        const ticket = randomUUID();
        tickets.set(ticket, req.params.profile_id);
        result = { ticket, expires_in_seconds: 30, instance_id: 'fake', profile_id: req.params.profile_id };
      } else if (req.verb === 'rescan-profiles') {
        if (opts.multiplex) for (const n of fs.existsSync(path.join(home, 'profiles')) ? fs.readdirSync(path.join(home, 'profiles')) : []) served.add(profileHome(n));
        result = { multiplex: opts.multiplex, served_profiles: [...served].map(nameOf) };
      }
      sock.end(`${JSON.stringify(result ? { ok: true, id: req.id, result } : { ok: false, id: req.id, error: `unknown verb: ${req.verb}` })}\n`);
    });
  });
  const sockPath = path.join(home, 'gateway.sock');
  fs.mkdirSync(home, { recursive: true });
  await new Promise((r) => control.listen(sockPath, r));

  return {
    calls,
    served,
    /** A gateway that serves its launch profile only (no gateway.multiplex_profiles). */
    setMultiplex: (on) => { opts.multiplex = on; if (!on) for (const h of served) if (h !== home) served.delete(h); },
    projectsOf: async (name) => (await of(profileHome(name))).projects,
    db: async (name) => (await of(profileHome(name))).db,
    stop: async () => {
      for (const ws of sockets) ws.terminate();
      await new Promise((r) => control.close(r));
      await new Promise((r) => httpServer.close(r));
      for (const { db } of state.values()) try { db.close(); } catch { /* closed */ }
    },
  };
}
