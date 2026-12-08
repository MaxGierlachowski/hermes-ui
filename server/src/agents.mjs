// Several Hermes profiles ("agents") of one Bereich at once (docs/decisions/0025-bereiche-and-agents.md).
// Each agent keeps its own state.db and its own gateway connection (a session ticket binds a connection
// to one profile). MultiStore and MultiGateway put them behind the single-profile interfaces server.mjs
// already uses: calls about one chat go to the agent that owns it, lists are merged, the lead agent (the
// one the data directory and the board belong to) answers everything else.

import { EventEmitter } from 'node:events';
import path from 'node:path';
import { Store } from './store.mjs';
import { HermesGateway } from './hermes-ws.mjs';

/** Bereiche (life areas) are Hermes Desktop's bot sections: `ui_meta['hermes-bots'].sectionId/sectionName`. */
export const BOTS_KEY = 'hermes-bots';
export const GENERAL = 'general';
export const sectionOf = (row) => {
  const m = row?.ui_meta?.[BOTS_KEY];
  return m?.sectionId ? { id: String(m.sectionId), name: String(m.sectionName || m.sectionId) } : null;
};

/**
 * The Bereiche over every profile: one per section the profiles carry, plus the ones Hermes UI keeps
 * itself while they are still empty (`saved`), plus "general" for the profiles without a section.
 */
export function bereicheOf(rows, saved = {}) {
  const out = new Map([[GENERAL, { id: GENERAL, name: 'Allgemein', agents: [] }]]);
  for (const [id, b] of Object.entries(saved)) if (b?.name) out.set(id, { id, name: b.name, agents: [] });
  for (const row of rows) {
    const s = sectionOf(row);
    const id = s?.id || GENERAL;
    if (!out.has(id)) out.set(id, { id, name: s.name, agents: [] });
    out.get(id).agents.push(String(row.name));
  }
  for (const b of out.values()) {
    const lead = saved[b.id]?.lead;
    b.lead = b.agents.includes(lead) ? lead : (b.agents.includes('default') ? 'default' : [...b.agents].sort()[0] || null);
  }
  return [...out.values()];
}

// The newest first, as Store.listSessions orders them.
const newestFirst = (a, b) => (b.effective_at - a.effective_at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

export class MultiStore {
  constructor(lead, file) {
    this.lead = lead;
    this.parts = new Map([[lead, new Store(file)]]);
    this.owners = new Map(); // session id -> agent
  }

  /** The lead agent's database (a Bereich switch): every other agent is dropped. */
  use(lead, file) {
    for (const s of this.parts.values()) s.use(null);
    this.lead = lead;
    this.parts = new Map([[lead, new Store(file)]]);
    this.owners.clear();
  }

  /** The other agents of the Bereich: name -> state.db path. */
  setPeers(peers) {
    for (const [name, s] of this.parts) if (name !== this.lead && !peers.has(name)) { s.use(null); this.parts.delete(name); }
    for (const [name, file] of peers) if (name !== this.lead && !this.parts.has(name)) this.parts.set(name, new Store(file));
    this.owners.clear();
  }

  get agents() { return [...this.parts.keys()]; }
  get main() { return this.parts.get(this.lead); }

  /** The agent a chat belongs to (the lead when nobody has it). */
  ownerOf(id) {
    if (this.owners.has(id)) return this.owners.get(id);
    for (const [name, s] of this.parts) {
      if (s.db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(id)) { this.owners.set(id, name); return name; }
    }
    return this.lead;
  }

  #of(id) { return this.parts.get(this.ownerOf(id)); }
  #tag(name, rows) { for (const r of rows) { r.agent = name; this.owners.set(r.id, name); } return rows; }
  #all(fn) { return [...this.parts].flatMap(([name, s]) => this.#tag(name, fn(s))); }

  // ---- lists over every agent ----
  listSessions(opts = {}) { return this.#all((s) => s.listSessions(opts)).sort(newestFirst).slice(0, opts.limit ?? 50); }
  sessionsByIds(ids) { return this.#all((s) => s.sessionsByIds(ids)).sort(newestFirst); }
  labelRows() { return this.#all((s) => s.labelRows()); }
  search(query, opts = {}) {
    const hits = [...this.parts.values()].map((s) => s.search(query, opts));
    const content = hits.flatMap((h) => h.content).sort((a, b) => a.score - b.score);
    return { title: hits.flatMap((h) => h.title).slice(0, opts.limit ?? 30), content: content.slice(0, opts.limit ?? 30) };
  }
  sessionsStartedBetween(from, to) { return this.#all((s) => s.sessionsStartedBetween(from, to)); }
  delegations(ids) { return [...this.parts.values()].flatMap((s) => s.delegations(ids)); }
  webhookRunsSince(since, limit) { return this.#all((s) => s.webhookRunsSince(since, limit)); }
  cronSessionFor(q) { for (const s of this.parts.values()) { const id = s.cronSessionFor(q); if (id) return id; } return null; }
  watermark() { return [...this.parts.values()].map((s) => s.watermark()).join('#'); }

  /** Per agent cursors for changedSince: `{ msg, act }` of the lead (what callers read) plus `parts`. */
  maxIds() {
    const parts = Object.fromEntries([...this.parts].map(([name, s]) => [name, s.maxIds()]));
    return { ...parts[this.lead], parts };
  }

  changedSince(msg, act, prev) {
    return [...this.parts].flatMap(([name, s]) => {
      const p = name === this.lead ? { msg, act } : prev?.parts?.[name] || s.maxIds();
      const ids = s.changedSince(p.msg, p.act);
      for (const id of ids) this.owners.set(id, name);
      return ids;
    });
  }

  /** The message cursor a client continues a chat from (`prev` from maxIds()). */
  cursorFor(id, prev) { return prev?.parts?.[this.ownerOf(id)]?.msg ?? prev?.msg; }

  // ---- one chat: the owning agent ----
  getSession(id) { const row = this.#of(id).getSession(id); if (row) row.agent = this.ownerOf(id); return row; }
  messages(id) { return this.#of(id).messages(id); }
  messagesPage(id, o) { return this.#of(id).messagesPage(id, o); }
  messagesAround(id, a, o) { return this.#of(id).messagesAround(id, a, o); }
  lastUserIdBefore(id, b) { return this.#of(id).lastUserIdBefore(id, b); }
  toolCallsFor(id, c, b) { return this.#of(id).toolCallsFor(id, c, b); }
  admissions(id, l) { return this.#of(id).admissions(id, l); }
  userRowsSince(id, s) { return this.#of(id).userRowsSince(id, s); }
  toolResult(id, c) { return this.#of(id).toolResult(id, c); }
  childRows(id) { return this.#of(id).childRows(id); }
  subagentSessions(id) { return this.#of(id).subagentSessions(id); }
  rootOf(id) { return this.#of(id).rootOf(id); }
  sessionBrief(id) { return this.#of(id).sessionBrief(id); }

  // ---- incremental scans (Paseo links, Hermes child agents) follow message ids: the lead only ----
  paseoRefs(since) { return this.main.paseoRefs(since); }
  childRefs(since) { return this.main.childRefs(since); }

  /** A chat titled exactly "Bot Chat" (where message_agent deliveries land) of one agent, newest first. */
  botChat(agent) {
    return this.parts.get(agent)?.db.prepare("SELECT id FROM sessions WHERE title = 'Bot Chat' AND archived = 0 AND parent_session_id IS NULL ORDER BY started_at DESC LIMIT 1").get()?.id || null;
  }
}

/** One gateway connection per agent; events of all of them arrive here, tagged with `agent`. */
export class MultiGateway extends EventEmitter {
  constructor({ hermesHome, profileHome, lead, store }) {
    super();
    this.hermesHome = hermesHome;
    this.store = store;
    this.lead = lead;
    this.parts = new Map([[lead, this.#wire(lead, new HermesGateway({ hermesHome, profileHome }))]]);
  }

  #wire(name, g) {
    g.on('event', (ev) => this.emit('event', { ...ev, agent: name }));
    g.on('snapshot', (id, snap) => this.emit('snapshot', id, snap));
    g.on('log', (m) => this.emit('log', name === this.lead ? m : `${name}: ${m}`));
    g.on('status', (ok) => (name === this.lead ? this.emit('status', ok) : this.emit('peer', name, ok)));
    return g;
  }

  get main() { return this.parts.get(this.lead); }
  get connected() { return this.main.connected; }
  get origin() { return this.main.origin; }
  get createParams() { return this.main.createParams; }
  get profileHome() { return this.main.profileHome; }
  of(agent) { return this.parts.get(agent) || null; }
  #for(id) { return this.parts.get(this.store.ownerOf(id)) || this.main; }

  /** Every agent's followed chats, as server.mjs reads and trims them. */
  get subscribed() {
    return { has: (id) => this.#for(id).subscribed.has(id), delete: (id) => this.#for(id).subscribed.delete(id) };
  }

  connect() { return this.main.connect(); }
  serves(home) { return this.main.serves(home); }
  identify() { return this.main.identify(); }

  /** The lead moves to another profile (a Bereich switch); its peers are dropped. */
  async setProfileHome(home, lead) {
    for (const [name, g] of this.parts) if (name !== this.lead) g.close();
    const g = this.main;
    this.parts = new Map([[lead, g]]);
    this.lead = lead;
    return g.setProfileHome(home);
  }

  /** The other agents of the Bereich: name -> profile home. */
  setPeers(peers) {
    for (const [name, g] of this.parts) if (name !== this.lead && !peers.has(name)) { g.close(); this.parts.delete(name); }
    for (const [name, home] of peers) {
      if (name === this.lead || this.parts.has(name)) continue;
      const g = this.#wire(name, new HermesGateway({ hermesHome: this.hermesHome, profileHome: home }));
      this.parts.set(name, g);
      g.connect();
    }
  }

  call(method, params, timeoutMs) { return this.main.call(method, params, timeoutMs); }
  /** A call in one agent's profile (cron.manage, projects.*): its own connection. */
  callAs(agent, method, params, timeoutMs) {
    const g = this.of(agent);
    return g ? g.call(method, params, timeoutMs) : Promise.reject(Object.assign(new Error(`unknown agent ${agent}`), { status: 404 }));
  }

  createSession(opts = {}) {
    const g = (opts.agent && this.of(opts.agent)) || this.main;
    return g.createSession(opts).then((r) => { this.store.owners.set(r.id, opts.agent && this.of(opts.agent) ? opts.agent : this.lead); return r; });
  }

  modelOptions() { return this.main.modelOptions(); }
  uploadImage(img, id) { return (id ? this.#for(id) : this.main).uploadImage(img); }
  transcribe(a) { return this.main.transcribe(a); }
  resume(id) { return this.#for(id).resume(id); }
  respondApproval(id, o) { return this.#for(id).respondApproval(id, o); }
  respondClarify(id, o) { return this.#for(id).respondClarify(id, o); }
  submit(id, o) { return this.#for(id).submit(id, o); }
  interrupt(id, g) { return this.#for(id).interrupt(id, g); }
  detach(id) { return this.#for(id).call('session.detach', { session_id: id }); }
}

export const stateDbOf = (home) => path.join(home, 'state.db');
