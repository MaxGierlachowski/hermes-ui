// Client for the running Hermes gateway, speaking the same protocol as the Hermes desktop app:
//   1. ~/.hermes/gateway.sock (one JSON line per request): `identify` + single-use `session-ticket`s
//   2. ws://127.0.0.1:<api_port>/api/ws, JSON-RPC 2.0, ticket in the subprotocol, no Origin header
//   3. REST on the same origin with `X-Hermes-Gateway-Ticket` (purpose native-http) for image upload + STT
// Nothing here restarts or reconfigures the gateway.

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

function control(socketPath, verb, params) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    let buf = '';
    const timer = setTimeout(() => { sock.destroy(); reject(new Error(`control ${verb}: timeout`)); }, 5000);
    sock.on('connect', () => sock.write(`${JSON.stringify({ protocol: 1, id: 1, verb, ...(params ? { params } : {}) })}\n`));
    sock.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      clearTimeout(timer);
      sock.end();
      try {
        const msg = JSON.parse(buf.slice(0, nl));
        if (msg.error) reject(new Error(`control ${verb}: ${JSON.stringify(msg.error)}`));
        else resolve(msg.result ?? msg);
      } catch (err) { reject(err); }
    });
    sock.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

const samePath = (a, b) => !!a && !!b && path.resolve(a) === path.resolve(b);

export class HermesGateway extends EventEmitter {
  // `profileHome`: the Hermes profile this connection works in (its session ticket names it). One gateway
  // serves every profile (gateway.multiplex_profiles), always through the launch home's control socket.
  constructor({ hermesHome = process.env.HERMES_HOME || path.join(os.homedir(), '.hermes'), profileHome = hermesHome } = {}) {
    super();
    this.hermesHome = hermesHome;
    this.profileHome = profileHome;
    this.controlSocket = path.join(hermesHome, 'gateway.sock');
    this.createParams = null; // session.create parameters the gateway accepts (runtime.describe), null = unknown
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.connected = false;
    this.identity = null;
    this.subscribed = new Set();
    this.backoff = 1000;
  }

  async identify() {
    this.identity = await control(this.controlSocket, 'identify');
    const served = this.identity.served_profiles || [];
    const own = served.find((p) => samePath(p.profile_id, this.profileHome));
    // Another profile than the launch one must be served by name; the launch profile keeps the old fallback.
    if (!own && !samePath(this.profileHome, this.hermesHome)) throw Object.assign(new Error(`the Hermes gateway does not serve the profile ${path.basename(this.profileHome)}`), { code: 'profile_not_served' });
    this.profileId = (own || served[0])?.profile_id || this.profileHome;
    this.origin = this.identity.api_origin;
    return this.identity;
  }

  /**
   * Whether the gateway serves `home` (a profile created a moment ago is served after a rescan, which the
   * gateway also runs by itself every 30 s). Asks nothing of an older gateway that serves one profile only.
   */
  async serves(home) {
    const served = async () => ((await control(this.controlSocket, 'identify')).served_profiles || []).some((p) => samePath(p.profile_id, home));
    if (samePath(home, this.hermesHome) || await served()) return true;
    await control(this.controlSocket, 'rescan-profiles').catch(() => {});
    return served();
  }

  /** Works in another profile from now on: a new connection with that profile's ticket. */
  async setProfileHome(home) {
    this.profileHome = home;
    this.subscribed.clear();
    this.createParams = null;
    const old = this.ws;
    this.ws = null;
    clearTimeout(this.reconnectTimer);
    if (old) { old.onclose = null; old.onmessage = null; old.close(); }
    this.#onClose({ reconnect: false });
    this.backoff = 1000;
    const opened = new Promise((resolve) => {
      const done = (ok) => { clearTimeout(timer); this.off('status', done); resolve(ok); };
      const timer = setTimeout(() => done(false), 10000);
      this.on('status', done);
    });
    await this.connect();
    return opened;
  }

  /** For good: no reconnect (an agent that left the Bereich). */
  close() {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; ws.onmessage = null; ws.close(); }
    this.#onClose({ reconnect: false });
  }

  async ticket(purpose, scope) {
    const res = await control(this.controlSocket, 'session-ticket', {
      profile_id: this.profileId,
      instance_id: this.identity.instance_id,
      purpose,
      ...(scope ? { scope } : {}),
    });
    return res.ticket;
  }

  async connect() {
    try {
      await this.identify();
      const ticket = await this.ticket('interactive', 'host');
      const wsUrl = `${this.origin.replace(/^http/, 'ws')}/api/ws`;
      // Node's WebSocket (undici) sends no Origin header, which the gateway requires for local clients.
      const ws = new WebSocket(wsUrl, ['hermes-gateway-v1', `hermes-gateway-ticket.${ticket}`]);
      this.ws = ws;
      ws.onopen = () => {
        this.connected = true;
        this.backoff = 1000;
        // Which session.create parameters this gateway takes (project_id links a chat to its label).
        this.call('runtime.describe', {}, 10000).then((d) => { this.createParams = new Set(d?.session_create?.parameters || []); }, () => {});
        this.emit('status', true);
        // Re-subscribe to sessions we were following before a reconnect.
        for (const id of this.subscribed) this.resume(id).catch(() => {});
      };
      ws.onmessage = (ev) => this.#onFrame(ev.data);
      ws.onclose = () => this.#onClose();
      ws.onerror = () => {};
    } catch (err) {
      this.emit('log', `gateway connect failed: ${err.message}`);
      this.#scheduleReconnect();
    }
  }

  #onClose({ reconnect = true } = {}) {
    const wasConnected = this.connected;
    this.connected = false;
    for (const { reject } of this.pending.values()) reject(new Error('gateway connection closed'));
    this.pending.clear();
    if (wasConnected) this.emit('status', false);
    if (reconnect) this.#scheduleReconnect();
  }

  #scheduleReconnect() {
    if (this.closed) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, 30000);
  }

  #onFrame(data) {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (msg.id != null && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      // A refusal's detail (e.g. a plugin RPC's own error) goes into the message, so callers can tell them apart.
      const detail = msg.error?.data && typeof msg.error.data === 'object' ? [msg.error.data.field, msg.error.data.detail].filter((x) => typeof x === 'string' && x).join(': ') : '';
      // The JSON-RPC code stays on the error (createSession turns -32602, invalid params, into a 400).
      if (msg.error) reject(Object.assign(new Error([msg.error.message || JSON.stringify(msg.error), detail].filter(Boolean).join(' – ')), { code: msg.error.code, data: msg.error.data }));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'event' && msg.params) this.emit('event', msg.params);
  }

  call(method, params = {}, timeoutMs = 30000) {
    if (!this.connected) return Promise.reject(new Error('Hermes gateway not connected'));
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method}: timeout`)); }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
  }

  async rest(method, urlPath, body) {
    if (!this.identity) await this.identify();
    const ticket = await this.ticket('native-http');
    const res = await fetch(`${this.origin}${urlPath}`, {
      method,
      headers: { 'X-Hermes-Gateway-Ticket': ticket, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    if (!res.ok) throw new Error(`${method} ${urlPath}: ${res.status} ${text.slice(0, 300)}`);
    return json;
  }

  // ---- high-level helpers ----

  // `model` + `provider` pin this one session (see models.mjs); omitted, the gateway's default applies.
  // A pair the gateway rejects (invalid params, e.g. a model the provider does not serve) is the
  // caller's mistake: status 400 with Hermes' message instead of a generic 500.
  // `cwd` + `projectId`: the chat's label (a Hermes project); the folder alone links it on gateways that do
  // not take project_id yet.
  async createSession({ title, model, provider, cwd, projectId } = {}) {
    const snap = await this.call('session.create', {
      source: 'gui',
      cwd: cwd || os.homedir(),
      ...(cwd ? { cwd_explicit: true } : {}),
      ...(projectId && this.createParams?.has('project_id') ? { project_id: projectId } : {}),
      ...(title ? { title } : {}),
      ...(model && provider ? { model, provider } : {}),
      request_id: randomUUID(),
      client: { name: 'hermes-ui', version: '0.1.0' },
    }).catch((err) => {
      if (err.code === -32602) err.status = 400;
      throw err;
    });
    const id = snap.session_id || snap.stored_session_id;
    this.subscribed.add(id);
    return { id, snap };
  }

  // Provider/model inventory of this backend's Hermes profile (credential pool + provider probe, can take
  // seconds on the gateway side), so the picker lists what that profile can use. The socket is already
  // bound to that profile by its session ticket (profile_id), so no params: ModelOptionsParams only knows
  // `profile` (a profile name) and rejects unknown fields such as `profile_id` with invalid_params.
  async modelOptions() {
    return this.call('model.options', {}, 60000);
  }

  // Subscribes this socket to the session's live events; the snapshot carries pending prompts.
  async resume(id) {
    const snap = await this.call('session.resume', { session_id: id, omit_messages: true });
    this.subscribed.add(id);
    this.emit('snapshot', id, snap);
    return snap;
  }

  async respondApproval(id, { generation, promptId, choice }) {
    if (!this.subscribed.has(id)) await this.resume(id);
    return this.call('approval.respond', { session_id: id, execution_generation: generation, prompt_id: promptId, choice });
  }

  async respondClarify(id, { generation, promptId, answer }) {
    if (!this.subscribed.has(id)) await this.resume(id);
    return this.call('clarify.respond', { session_id: id, execution_generation: generation, prompt_id: promptId, answer });
  }

  // While a gateway turn runs in this session, Hermes forwards the prompt to the owner's FIFO
  // (session_admissions, answer { status: 'queued', admission_id }): it runs as the next turn.
  async submit(id, { text, attachments = [], voice = false }) {
    if (!this.subscribed.has(id)) await this.resume(id);
    return this.call('prompt.submit', {
      session_id: id,
      text,
      submission_id: randomUUID(),
      ...(attachments.length ? { attachments } : {}),
      ...(voice ? { voice_turn: true } : {}),
    });
  }

  async interrupt(id, executionGeneration) {
    return this.call('session.interrupt', { session_id: id, execution_generation: executionGeneration });
  }

  async uploadImage({ data, type, name }) {
    const res = await this.rest('POST', '/api/chat/image-upload', { data_url: `data:${type};base64,${data}`, filename: name });
    return { path: res.path, mime: res.mime_type || type };
  }

  async transcribe({ data, type }) {
    return this.rest('POST', '/api/audio/transcribe', { data_url: `data:${type};base64,${data}`, mime_type: type });
  }
}
