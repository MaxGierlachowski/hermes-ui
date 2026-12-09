#!/usr/bin/env node
// Hermes UI: local web UI for Hermes sessions. Binds to 127.0.0.1 only.
//   reads   ~/.hermes/state.db (read-only) for the board and transcripts,
//   writes  through the gateway WebSocket the Hermes desktop app uses (session.create / prompt.submit),
//   pushes  live updates to the browser via Server-Sent Events.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { loadConfig } from './src/config.mjs';
import { needsBasePath, renderIndex, withBasePath } from './src/page.mjs';
import { IrohGateway } from './src/iroh.mjs';
import { t, setLang } from './src/i18n.mjs';
import { MultiStore, MultiGateway, bereicheOf, sectionOf, stateDbOf, BOTS_KEY, GENERAL } from './src/agents.mjs';
import { sessionPage } from './src/session-page.mjs';
import { Board } from './src/board.mjs';
import { Remote } from './src/remote.mjs';
import { Devices } from './src/devices.mjs';
import { Paseo } from './src/paseo.mjs';
import { createImageResolver, real, sendFile } from './src/local-files.mjs';
import { extractMediaTags, mediaKind } from './src/media-tags.mjs';
import { attachmentHeader, createFileAccess, inlineType } from './src/file-access.mjs';
import { fileRefKeys } from '../shared/file-refs.ts';
import { Inbox } from './src/inbox.mjs';
import { Push } from './src/push.mjs';
import { parseNotify, readNotifyBody } from './src/notify.mjs';
import { cachedModelOptions, modelChoice, pickerOptions } from './src/models.mjs';
import { Automations } from './src/automations.mjs';
import { parseUserMessage, previewOf } from './src/user-markers.mjs';
import { Outbox, queuedRow } from './src/outbox.mjs';
import { PASEO_ACTIONS, callsOf, paseoItem, paseoTool } from './src/paseo-calls.mjs';
import { linkRel, mergeLink, outputIds, paseoTerminal, REL_RANK } from './src/paseo-cli.mjs';
import { HermesAgents } from './src/hermes-agents.mjs';
import { agentColumn, agentsBusy, isBusyState, sortAgents } from './src/agent-column.mjs';
import { blockKey, hermesBlock, hermesLimit, hermesRecovery, hermesRetryLimit, isLimitText, limitSentence, limitState, paseoBlock, paseoRecovery } from './src/agent-limit.mjs';
import { Accounts, HermesPool } from './src/accounts.mjs';
import { Usage } from './src/usage.mjs';
import { LimitStore } from './src/limit-store.mjs';
import { extraLinks, mergeCardLinks } from './src/agent-links.mjs';
import { WakeState, wakePending } from './src/wake-state.mjs';
import { Library } from './src/library/index.mjs';
import { handleLibrary } from './src/library/routes.mjs';
import { createPluginHost } from './src/plugins/host.mjs';
import { QuickChats, parseFeedCursor, threadSummary } from './src/quick-chat.mjs';
import { ActiveProfile, PROFILE_NAME, dataDirOf, decodeDataUrl, hermesRoot, homeOf, profileEntry, profileOf } from './src/profiles.mjs';
import { Labels, slugify } from './src/labels.mjs';
import { DEFAULT_LABEL } from '../shared/labels.ts';
import { LiveStream, buildReader } from './src/live.mjs';
import QRCode from 'qrcode';

const cfg = loadConfig(process.argv.slice(2));
setLang(cfg.lang);
const TOKEN = cfg.token;
const PORT = cfg.port;
const HOST = cfg.host;
const HERMES_HOME = cfg.hermesHome;
// Projects = Hermes profiles (ADR 0024): the backend works in one profile at a time, the launch profile until
// the user picks another (data/profile.json). Everything that belongs to a profile follows activateProfile().
const HERMES_ROOT = hermesRoot(HERMES_HOME);
const LAUNCH_PROFILE = profileOf(HERMES_HOME);
const activeProfile = new ActiveProfile(cfg.dataDir, LAUNCH_PROFILE);
const profileHomeOf = (name) => (name === LAUNCH_PROFILE ? HERMES_HOME : homeOf(HERMES_ROOT, name));
if (!fs.existsSync(profileHomeOf(activeProfile.name))) activeProfile.name = LAUNCH_PROFILE;
let profileHome = profileHomeOf(activeProfile.name);
const profileData = (name = activeProfile.name) => dataDirOf(cfg.dataDir, LAUNCH_PROFILE, name);
// Real paths of files that stored assistant replies attached with MEDIA:<path>; filled by mapRows().
const mediaFiles = new Set();
// The first root follows the active profile (its image cache).
const imageRoots = [path.join(profileHome, 'cache'), cfg.paseoHome, ...cfg.imageRoots];
const resolveImage = createImageResolver({
  roots: imageRoots,
  tempPrefixes: ['paseo-attachments-'],
  files: mediaFiles,
});
// Files chats mention: file chips, MEDIA attachments of any type, preview and download (src/file-access.mjs).
const files = createFileAccess({ roots: cfg.files.roots, maxPreviewBytes: cfg.files.maxPreviewMb * 1024 * 1024, maxDownloadBytes: cfg.files.maxDownloadMb * 1024 * 1024 });
const SYSTEM_SOURCES = new Set(['cron', 'tool', 'subagent', 'oneshot', 'webhook', 'kanban', 'api_server']);

const WEB_DIST = cfg.uiDir;

// Bereiche and agents (ADR 0025): the active profile leads its Bereich; the other agents of it are served
// alongside (src/agents.mjs), each with its own state.db and gateway connection.
const store = new MultiStore(activeProfile.name, stateDbOf(profileHome));
// Hermes' own child agents (delegate_task, terminal `hermes chat`), shown like Paseo agents.
let hermesAgents = new HermesAgents({ store, hermesHome: HERMES_ROOT });
// Paseo is optional: HERMES_UI_PASEO=off, or simply no daemon running (it then stays disconnected quietly).
const paseo = new Paseo({ url: cfg.paseo.url, opsLoopFile: cfg.paseo.opsLoopFile, source: cfg.paseo.source, mcp: cfg.paseo.mcp, respond: cfg.paseo.respond });
const PASEO_ON = cfg.paseo.mode !== 'off';
// The account pool for the usage-limit indicator (src/accounts.mjs); read only while a card shows a limit.
const accounts = new Accounts({ command: PASEO_ON ? cfg.limits.accountsCmd : 'off', paseoHome: cfg.paseoHome });
// Claude usage of all accounts for the ⓘ overview (src/usage.mjs): Paseo's pool and every Hermes profile's.
const usage = new Usage({
  accounts,
  homes: () => {
    const names = [...new Set([LAUNCH_PROFILE, ...(profilesSupported ? profileRows.map((r) => r.name) : [])])];
    const homes = new Map([[HERMES_ROOT, 'default'], ...names.map((n) => [profileHomeOf(n), n])]);
    return [...homes].map(([home, profile]) => ({ home, profile }));
  },
});
const devices = new Devices(cfg.dataDir);
const inbox = new Inbox(profileData(), cfg.inbox);
const push = cfg.push.enabled ? new Push(cfg.dataDir, { subject: cfg.push.subject || (/^https:/.test(cfg.uiUrl) ? cfg.uiUrl : ''), fcmServiceAccount: cfg.push.fcmServiceAccount }) : null;
// Remote access (HERMES_UI_REMOTE). In proxy mode (HERMES_UI_AUTH=proxy) it is always off: the proxy in
// front of us (agentbox) owns remote access and device pairing.
const remote = cfg.auth === 'proxy'
  ? Object.assign(new EventEmitter(), { state: { mode: 'off', status: 'off', url: null, error: null }, start() {}, stop() {} })
  : cfg.remote === 'iroh'
    ? new IrohGateway({ port: PORT, dataDir: cfg.dataDir, iroh: cfg.iroh })
    : new Remote({ mode: cfg.remote, port: PORT, dataDir: cfg.dataDir, authKey: cfg.tailscale.authKey, hostname: cfg.tailscale.hostname });
let lastRemoteLog = '';
remote.on('state', (st) => {
  const line = `remote ${st.mode}: ${st.status}${st.url ? ` ${st.url}` : ''}${st.endpointId ? ` endpoint ${st.endpointId}` : ''}${st.relayUrl ? ` via ${st.relayUrl}` : ''}${st.loginUrl ? ` login: ${st.loginUrl}` : ''}${st.error ? ` (${st.error})` : ''}`;
  if (line !== lastRemoteLog) console.log((lastRemoteLog = line));
  broadcast('remote', remoteView());
});
const remoteView = () => ({ ...remote.state, uiUrl: cfg.uiUrl || null, auth: cfg.auth, pairingUrl: cfg.auth === 'proxy' ? cfg.pairingUrl || null : null, basePath: cfg.basePath });
// The iroh gateway admits only paired devices (plus everyone while a pairing code is open).
const syncIrohAccess = () => {
  if (cfg.remote !== 'iroh') return;
  remote.setAccess(devices.irohIds(), devices.pairingOpen());
};
setInterval(syncIrohAccess, 30000);
const board = new Board(profileData());
// The Chat tab's sessions (ADR 0022): marked when created, never board cards.
const quick = new QuickChats(profileData());
// Skills and MCP servers of every target; changes reach the clients as `library` events (they refetch).
const library = cfg.library.enabled
  ? new Library({ dataDir: cfg.dataDir, hermesHome: HERMES_HOME, paseoHome: cfg.paseoHome, env: cfg.library.env, hermesBin: cfg.library.hermesBin, intervalS: cfg.library.intervalS })
  : null;
const outbox = new Outbox(board);
const gateway = new MultiGateway({ hermesHome: HERMES_HOME, profileHome, lead: activeProfile.name, store });
// Labels = the Bereich's Hermes projects, the same in each of its agents (src/labels.mjs); every change reaches the clients.
const labelList = () => ({ supported: labels.supported, labels: labels.list(), profile: activeProfile.name, bereich: bereich.id });
const labels = new Labels({
  gateway,
  dir: () => path.join(cfg.projectsDir, slugify(bereich.name)),
  peers: () => store.agents.filter((a) => a !== store.lead),
  onChange: () => broadcast('labels', labelList()),
});
// The active Bereich ({ id, name, lead, agents }); set from the profiles Hermes lists (syncBereich).
let bereich = { id: GENERAL, name: 'Allgemein', lead: activeProfile.name, agents: [activeProfile.name] };

// ---------- live state from gateway events ----------
const live = new Map(); // sessionId -> { running, activity, prompts: Map<prompt_id, prompt>, generation, at }
const getLive = (id) => {
  if (!live.has(id)) live.set(id, { running: undefined, activity: '', prompts: new Map(), generation: null, at: 0 });
  return live.get(id);
};

// Pending approval/clarify prompts as the board shows them (shape of CanonicalPendingPrompt).
function promptView(p) {
  return {
    promptId: p.prompt_id,
    kind: p.kind,
    generation: p.execution_generation,
    command: p.command || null,
    description: p.description || null,
    question: p.question || null,
    choices: Array.isArray(p.choices) ? p.choices : [],
    multiSelect: !!p.multi_select,
    edit: p.edit || null,
    timeoutS: p.timeout_s ?? null,
    at: p.at || Date.now(),
  };
}
function setPrompts(id, prompts) {
  const lv = getLive(id);
  lv.prompts = new Map((prompts || []).filter((p) => p?.prompt_id && (p.kind === 'approval' || p.kind === 'clarify')).map((p) => [p.prompt_id, { ...p, at: Date.now() }]));
}

const plain = (s) => String(s ?? '').replace(/```[\s\S]*?```/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`|^#+\s|^\s*[-*]\s/gm, '');
const clip = (s, n) => {
  const t = plain(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// First prompt as the card shows it: the user's own words, or the title of a delivered event.
function cleanPrompt(text) {
  const p = previewOf(text);
  if (p.event) return p.text;
  const skill = p.text.match(/^⚡ Skill „[^“]+“/);
  return (skill ? skill[0] : p.text).replace(/^"|"$/g, '').trim();
}

// Latest user row is a delivered event (webhook, cron, background notice) newer than the last reply.
function eventActivity(row) {
  if (!row.last_user || (row.last_user_id ?? 0) <= (row.last_assistant_id ?? 0)) return '';
  const p = previewOf(row.last_user, { kind: row.last_user_kind });
  return p.event ? `🔔 ${p.route ? `${p.route}: ` : ''}${p.text}` : '';
}

function columnFor(row, lv, src) {
  if (row.archived) return 'done';
  if (lv?.prompts?.size) return 'waiting';
  const running = lv?.running === true || ((row.admitted || row.leased) && lv?.running !== false);
  if (running) return 'doing';
  if (SYSTEM_SOURCES.has(src) && src !== 'kanban') {
    // Cron/oneshot runs stamp ended_at when they finish; until then the run is in flight.
    if (!row.ended_at && row.message_count > 0 && Date.now() / 1000 - (row.last_activity_at || row.started_at) < 1800) return 'doing';
    if (!row.ended_at && !row.message_count && Date.now() / 1000 - row.started_at < 90) return 'doing';
    return 'done';
  }
  if (!row.last_msg_id) return 'new';
  if (isCronMirror(row)) return 'done';
  // Interactive sessions never go to Done by themselves: only the user moves them there.
  return 'waiting';
}

// Slack sessions that only carry a cron job's delivery (no conversation of their own).
const isCronMirror = (row) => /^\[Cron delivery/.test(row.first_prompt || '');

function sourceLabel(row) {
  if (quick.has(row.id)) return 'chat';
  if (board.data.created[row.id]) return 'kanban';
  if (row.created_source === 'desktop' || row.source === 'gui' || row.source === 'local') return 'desktop';
  return row.source;
}

// ---------- Paseo agents per session (derived from Hermes' own transcript) ----------
// rel: created (session started the agent) > steers (sent it messages / answered permissions / archived it)
//      > watches (only read it: get_agent, read_timeline, wait_for_agent).
// Through paseo-mcp or through the terminal (paseo CLI, scripts that create an agent; src/paseo-cli.mjs).
const sessionAgents = new Map(); // sessionId -> Map<agentRef, link from mergeLink()>
const agentSessions = new Map(); // agentRef -> Set<sessionId>
const pendingCreates = new Map(); // tool_call_id -> { sessionId, named, ts }: terminal calls whose output may name a new agent
let paseoScanned = 0;
const UUID = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/;
const FULL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Lineage: links are kept under the root session (parent_session_id chain), the one the board shows.
const roots = new Map(); // sessionId -> root id (known sessions only; parents never change)
function rootOf(id) {
  if (roots.has(id)) return roots.get(id);
  const r = store.rootOf(id);
  if (r) roots.set(id, r);
  return r || id;
}
const knownSession = (id) => roots.has(id) || (rootOf(id), roots.has(id));
function linkAgent(sessionId, ref, rel, at, opts) {
  sessionId = rootOf(sessionId);
  if (!ref) return;
  const m = sessionAgents.get(sessionId) || new Map();
  m.set(ref, mergeLink(m.get(ref), rel, at, opts));
  sessionAgents.set(sessionId, m);
  if (!agentSessions.has(ref)) agentSessions.set(ref, new Set());
  agentSessions.get(ref).add(sessionId);
}
function scanPaseoRefs() {
  const touched = new Set();
  for (const r of store.paseoRefs(paseoScanned)) {
    paseoScanned = Math.max(paseoScanned, r.id);
    if (r.role === 'tool') {
      const m = String(r.content || '').match(/"id"\s*:\s*"([0-9a-f-]{36})"/) || String(r.content || '').match(UUID);
      if (m) { linkAgent(r.session_id, m[1], 'created', r.timestamp); touched.add(rootOf(r.session_id)); }
      continue;
    }
    // Direct calls and calls through Hermes' tool_call wrapper alike.
    for (const [callId, list] of callsOf(r.tool_calls)) for (const { name, args } of list) {
      if (name === 'terminal') {
        // CLI refs count only when the daemon knows them (strict); an id in the output only when that
        // agent was created during the call (window, checked in paseoFor).
        const cli = paseoTerminal(args.command);
        for (const { ref, rel } of cli.refs) { linkAgent(r.session_id, ref, rel, r.timestamp, { strict: true }); touched.add(rootOf(r.session_id)); }
        if (cli.creates) pendingCreates.set(callId, { sessionId: r.session_id, named: cli.named, sure: cli.sure, ts: r.timestamp });
        continue;
      }
      if (!paseoTool(name)) continue;
      const ref = String(args.agent_id || '').trim();
      if (!ref) continue;
      const rel = /send_message|respond_permission|archive_agent/.test(name) ? 'steers' : 'watches';
      linkAgent(r.session_id, ref, rel, r.timestamp);
      touched.add(rootOf(r.session_id));
    }
  }
  const now = Date.now() / 1000;
  for (const [callId, p] of pendingCreates) {
    const res = store.toolResult(p.sessionId, callId);
    if (!res) { if (now - p.ts > 6 * 3600) pendingCreates.delete(callId); continue; }
    pendingCreates.delete(callId);
    const ids = outputIds(res.content, p.named);
    for (const id of ids) {
      linkAgent(p.sessionId, id, 'created', p.ts, { strict: true, window: [p.ts - 10, res.timestamp + 10], single: p.sure && ids.length === 1 });
      touched.add(rootOf(p.sessionId));
    }
  }
  if (touched.size) linksDirty = true;
  return touched;
}

// Links beyond the transcript (src/agent-links.mjs): agent labels naming a session, successors
// (labels.predecessor) inheriting their predecessor's chats, agents attached by hand on a card.
let links = { bySession: new Map(), predecessors: new Map(), missing: new Set() };
let linksDirty = true;
const agentRoots = new Map(); // agentId -> Set<root session id> (from `links`)
const labelSig = new Map(); // agentId -> labels as last seen (a change rebuilds the links)
// Transcript links of one agent (for what a successor inherits).
function directLinks(agentId) {
  const out = [];
  const createdAt = paseo.view(agentId).createdAt;
  for (const [sid, refs] of sessionAgents) for (const [ref, link] of refs) {
    if (ref !== agentId && !(ref.length >= 6 && agentId.startsWith(ref))) continue;
    const rel = linkRel(link, createdAt);
    if (rel) out.push({ sessionId: sid, rel });
  }
  return out;
}
function extraIndex() {
  if (!linksDirty) return links;
  linksDirty = false;
  const knownIds = new Set();
  for (const refs of sessionAgents.values()) for (const ref of refs.keys()) if (FULL_ID.test(ref)) knownIds.add(ref);
  links = extraLinks({ agents: paseo.agents, direct: directLinks, manual: board.data.attached, isSession: knownSession, rootOf, knownIds });
  agentRoots.clear();
  for (const [sid, m] of links.bySession) for (const aid of m.keys()) {
    if (!agentRoots.has(aid)) agentRoots.set(aid, new Set());
    agentRoots.get(aid).add(sid);
  }
  // Archived predecessors are not in the live list: load them, their 'agent' event rebuilds the chain.
  for (const id of links.missing) paseo.ensure(id);
  return links;
}
const detachedFrom = (sessionId, agentId) => !!board.data.detached[sessionId]?.[agentId];
// Agent refs may be short prefixes (like `paseo ls` prints); resolve against what the daemon knows.
function paseoFor(sessionId) {
  const refs = sessionAgents.get(sessionId) || new Map();
  const extra = extraIndex().bySession.get(sessionId);
  if (!refs.size && !extra) return [];
  const transcript = new Map();
  for (const [ref, link] of refs) {
    const id = paseo.resolve(ref) || (!link.strict && UUID.test(ref) ? ref : null);
    if (!id) continue;
    if (!paseo.agents.has(id)) paseo.ensure(id); // archived ones load lazily and push a card update
    const rel = linkRel(link, paseo.view(id).createdAt);
    if (!rel) continue;
    const prev = transcript.get(id);
    if (!prev || REL_RANK[rel] > REL_RANK[prev.rel]) transcript.set(id, { rel, linkedAt: link.at });
  }
  const list = [];
  for (const [id, l] of mergeCardLinks(transcript, extra, board.data.detached[sessionId])) {
    if (!paseo.agents.has(id)) paseo.ensure(id);
    const pred = links.predecessors.get(id) || null;
    list.push({ ...paseo.view(id), ...l, ...(pred ? { successorOf: pred, predecessorTitle: paseo.view(pred).title || pred.slice(0, 8) } : {}) });
  }
  return sortAgents(list);
}
// Follow-up turns on their way (src/wake-state.mjs): a helper finished, Hermes has not started the turn
// with its result yet. Re-read when the plugin writes the file (fs.watch), right before a card is built
// (at most every 250 ms: only a stat when nothing changed), after an agent update, and every 2 s; cards
// whose answer changed are pushed. The agent's end and the plugin's entry arrive within milliseconds of
// each other, so a card never shows Waiting in between.
const wakeState = new WakeState({ hermesHome: HERMES_ROOT });
let wakeByRoot = new Map();
let wakeSig = '';
function refreshWake() {
  try {
    const next = wakeState.byRoot(rootOf);
    const sig = JSON.stringify([...next].sort());
    if (sig === wakeSig) return [];
    const changed = new Set([...wakeByRoot.keys(), ...next.keys()]);
    wakeByRoot = next;
    wakeSig = sig;
    return [...changed];
  } catch (err) { console.error('wake state', err.message); return []; }
}
refreshWake();
let wakeReadAt = 0;
function freshWake(force = false) {
  if (!force && Date.now() - wakeReadAt < 250) return;
  wakeReadAt = Date.now();
  for (const id of refreshWake()) pushCard(id);
}
const wakeWatchers = new Map(); // directory -> fs.FSWatcher
function watchWake() {
  for (const file of wakeState.files()) {
    const dir = path.dirname(file);
    if (wakeWatchers.has(dir) || !fs.existsSync(dir)) continue;
    try {
      const w = fs.watch(dir, () => freshWake(true));
      w.on('error', () => { w.close(); wakeWatchers.delete(dir); });
      wakeWatchers.set(dir, w);
    } catch { /* not watchable: the timer still reads it */ }
  }
}
watchWake();
const wakeFor = (row, lv) => {
  freshWake();
  return wakePending(wakeByRoot.get(row.id), Math.max(row.last_activity_at || 0, (lv?.at || 0) / 1000));
};
// All agents of a chat: Paseo agents and Hermes' own children.
const agentsFor = (sessionId) => sortAgents([...paseoFor(sessionId), ...hermesAgents.agentsFor(sessionId)]);
// Chats with a running Hermes child: re-checked on a timer (a process can end without a state.db write,
// and profile databases are not part of the poll).
const childWatch = new Map(); // chat id -> signature of its children's states
const sessionsOfAgent = (id) => {
  const sessions = new Set([...(agentSessions.get(id) || [])]);
  for (const [ref, set] of agentSessions) if (ref !== id && id.startsWith(ref)) set.forEach((s) => sessions.add(s));
  extraIndex();
  agentRoots.get(id)?.forEach((s) => sessions.add(s));
  return sessions;
};
paseo.on('agent', (id) => {
  // New agents and changed labels can add or move links: rebuild, and update the cards before and after.
  const before = new Set(agentRoots.get(id) || []);
  const sig = JSON.stringify(paseo.agents.get(id)?.labels || null);
  if (labelSig.get(id) !== sig) { labelSig.set(id, sig); linksDirty = true; }
  for (const sid of new Set([...before, ...sessionsOfAgent(id)])) pushCard(sid);
  observeAgent(id);
  // A finished agent's wake entry may land a moment after its update: look again shortly.
  if (!isBusyState(paseo.view(id).state)) setTimeout(() => freshWake(true), 400).unref?.();
});
paseo.on('status', (ok) => {
  console.log(`paseo ${ok ? `connected (${paseo.sourceLabel})` : 'disconnected'}`);
  linksDirty = true;
  for (const sid of new Set([...sessionAgents.keys(), ...extraIndex().bySession.keys()])) pushCard(sid);
});
paseo.on('log', (m) => console.log(m));

// Cron ticks that never ran an agent leave an empty session row behind; they are noise.
const isEmptyShell = (row) => SYSTEM_SOURCES.has(row.source) && !row.message_count && !row.ended_at
  && Date.now() / 1000 - row.started_at >= 90 && !board.data.created[row.id];

// ---------- usage limits (src/agent-limit.mjs, docs/features.md "Usage limits", ADR 0021) ----------
const LIMIT_OPTS = { grace: cfg.limits.grace };
// Hermes' own last-turn limits and the continuations sent (one per limit), across restarts.
const limitStore = new LimitStore(profileData());
let hermesPool = new HermesPool({ hermesHome: profileHome });
// Limit text from the end of an agent's timeline, for agents whose lastError does not say it: only the
// sentence naming the limit is kept (nothing else of the transcript). agentId -> { sig, text|null }
const timelineLimits = new Map();
function limitTextOf(a) {
  if (a.provider === 'hermes' || (a.state !== 'error' && a.state !== 'archived') || isLimitText(a.lastError)) return null;
  if (a.state === 'archived' && !a.lastError) return null;
  const sig = `${a.updatedAt}`;
  const hit = timelineLimits.get(a.id);
  if (hit?.sig === sig) return hit.text;
  if (timelineLimits.size > 500) timelineLimits.clear();
  timelineLimits.set(a.id, { sig, text: null });
  paseo.timeline(a.id, 6).then(({ items }) => {
    const last = items.slice(-3).reverse().find((it) => ['error', 'notice', 'assistant'].includes(it.role) && String(it.text || '').length < 600 && isLimitText(it.text));
    if (!last) return;
    timelineLimits.set(a.id, { sig, text: limitSentence(last.text) });
    for (const sid of sessionsOfAgent(a.id)) pushCard(sid);
  }).catch(() => {});
  return null;
}

// What a continuation says. To a Paseo agent: carry on (its chat keeps the whole context). To Hermes (its
// own limit, or a Paseo agent when paseo-mcp is not available): a marked notice turn
// (src/user-markers.mjs shows it as an event, not as the user's words).
const AGENT_CONTINUE = 'Your usage limit is over. Continue where you left off.';
function hermesContinue(block) {
  if (block.source === 'hermes') return '[Hermes UI: usage limit over]\nThe usage limit that stopped your last turn is over. Continue where you left off.';
  return `[Hermes UI: usage limit over]\nPaseo agent "${block.agentTitle}" (${block.agentId}) stopped on a usage limit; its account is free again. Continue it with paseo_send_message (agent_id ${block.agentId}).`;
}
const continuing = new Set();
/**
 * Continues blocked work once (the record is written before sending): a Paseo agent directly, Hermes' own
 * limit (or an agent without paseo-mcp) through a turn of the chat. A failed send is not retried another way.
 */
async function continueWork(sessionId, block, key) {
  if (continuing.has(key) || limitStore.resume(key) || block.archived) return;
  continuing.add(key);
  const direct = block.source === 'paseo' && paseo.canSend;
  limitStore.markResume(key, { how: direct ? 'paseo' : 'hermes', sessionId, agentId: block.agentId });
  try {
    if (direct) await paseo.continueAgent(block.agentId, AGENT_CONTINUE);
    else {
      const lv = getLive(sessionId);
      await gateway.submit(sessionId, { text: hermesContinue(block) });
      lv.running = true; lv.activity = t('started'); lv.at = Date.now();
    }
    limitStore.updateResume(key, { ok: true });
    console.log(`limit: continued ${block.source === 'hermes' ? `chat ${sessionId.slice(0, 8)}` : `agent ${block.agentId.slice(0, 8)}`} (usage limit over)`);
  } catch (err) {
    limitStore.updateResume(key, { ok: false, error: clip(err.message, 200) });
    console.warn(`limit: continuing ${sessionId.slice(0, 8)} failed: ${err.message}`);
  } finally {
    continuing.delete(key);
    pushCard(sessionId);
  }
}

// Cards with a limit: re-checked while it lasts (the pool, the clock and Hermes' auth.json decide when it
// is over). sessionId -> { at: next check (unix s), hermes: whether it waits for Hermes' credentials }
const limitCards = new Map();
function limitFor(row, agents, lv, { done = false, wake = false } = {}) {
  const sessionId = row.id;
  const now = Date.now() / 1000;
  let limit = null;
  if (!done) {
    const texts = new Map();
    for (const a of agents) { const x = limitTextOf(a); if (x) texts.set(a.id, x); }
    const candidates = agents.some((a) => a.provider !== 'hermes' && (isLimitText(a.lastError) || texts.has(a.id)));
    let block = candidates ? paseoBlock({ agents, now, opts: LIMIT_OPTS, limitTextOf: (id) => texts.get(id) || null, chatActivity: Math.max(row.last_activity_at || 0, (lv?.at || 0) / 1000) }) : null;
    let recovery = null;
    if (block) recovery = paseoRecovery(block, accounts.pool(), { now, poolAt: accounts.listAt, opts: LIMIT_OPTS });
    else if (lv?.running && lv.retryLimit) {
      // Hermes waits inside its running turn for a rate limit: blocked; the turn goes on by itself.
      const r = lv.retryLimit;
      block = { source: 'hermes', agentId: null, agentTitle: 'Hermes', account: null, archived: false, since: r.at, resetAt: r.resetAt, text: r.text };
      recovery = { recovered: false, resetAt: r.resetAt };
    } else {
      block = hermesBlock(limitStore.hermesLimit(sessionId), { now, running: !!lv?.running, opts: LIMIT_OPTS });
      if (block) recovery = hermesRecovery(block, hermesPool.credentials(block.provider), { now, opts: LIMIT_OPTS });
    }
    if (block) {
      const key = blockKey(block, sessionId);
      const canResume = cfg.limits.resume && !lv?.retryLimit && !block.archived && (block.source === 'paseo' && paseo.canSend ? true : gateway.connected);
      const previous = limitStore.previous(block.source === 'paseo' ? { agentId: block.agentId } : { sessionId });
      const st = limitState({ block, recovery, resume: limitStore.resume(key), previous, canResume, busy: sessionRunning(sessionId, row) || wake, now, opts: LIMIT_OPTS });
      limit = st.limit;
      if (st.resume) continueWork(sessionId, block, key);
    }
    if (limit) limitCards.set(sessionId, { at: now + (limit.resetAt && limit.resetAt > now ? Math.min(60, limit.resetAt - now + 1) : 60), hermes: block.source === 'hermes' });
  }
  if (!limit) limitCards.delete(sessionId);
  return limit;
}
accounts.on('change', () => { for (const sid of limitCards.keys()) pushCard(sid); });
// A limit ends by time (reset, Hermes' credentials, the resume timeout) and by the pool: re-check.
setInterval(() => {
  const now = Date.now() / 1000;
  for (const [sid, c] of limitCards) if (now >= c.at) pushCard(sid);
  if (limitCards.size) accounts.pool();
}, 15_000).unref?.();

function toCard(row) {
  const lv = live.get(row.id);
  const src = sourceLabel(row);
  let column = columnFor(row, lv, src);
  const autoColumn = column;
  const ov = board.data.overrides[row.id];
  // Done sticks until the user writes again (new user message); other manual columns until any new message.
  const overridden = ov && (ov.column === 'done'
    ? (row.last_user_id ?? 0) <= (ov.userMsgId ?? ov.msgId) && !(lv?.running && lv.at > ov.at)
    : (row.last_msg_id ?? 0) <= ov.msgId);
  if (overridden) column = ov.column;
  const pending = lv?.prompts?.size ? [...lv.prompts.values()].map(promptView) : [];
  // N6: Hermes is done, but agents it started or steers are still at work -> Doing, not Waiting
  // (src/agent-column.mjs; Paseo agents and Hermes' own subagents / terminal runs alike).
  // account: the agent's label (or paseo-multi-account's assignment); poolAccount: the assignment, the pool's id.
  const agents = agentsFor(row.id).map((a) => (a.provider === 'hermes' ? a : { ...a, account: a.account || accounts.accountOf(a.id), poolAccount: accounts.accountOf(a.id) }));
  const kids = agents.filter((a) => a.provider === 'hermes');
  if (kids.some((a) => a.state === 'running')) childWatch.set(row.id, kids.map((a) => `${a.id}=${a.state}`).join(','));
  else childWatch.delete(row.id);
  const wake = !SYSTEM_SOURCES.has(row.source) && wakeFor(row, lv);
  // Usage limit (src/agent-limit.mjs): a Paseo agent of the chat, or Hermes itself, is blocked by a limit.
  // Moved to Done by the user: neither shown nor continued.
  const limit = SYSTEM_SOURCES.has(row.source) ? null : limitFor(row, agents, lv, { done: !!overridden && column === 'done', wake });
  const ac = agentColumn({ autoColumn, column, overridden: !!overridden, pending: pending.length, system: SYSTEM_SOURCES.has(row.source), agents, limit, wake, t });
  column = ac.column;
  const paseoNote = ac.note;
  let activity = '';
  if (pending.length) {
    const p = pending[0];
    activity = p.kind === 'approval' ? t('approvalNeeded', { what: p.description || p.command }) : t('question', { what: p.question });
  } else if (paseoNote && autoColumn === 'waiting') activity = limit ? `⏳ ${paseoNote}` : paseoNote;
  else if (limit && autoColumn === 'doing') activity = `⏳ ${paseoNote || t('limitNote', { title: limit.agentTitle })}`;
  else if (autoColumn === 'doing') activity = lv?.activity || row.last_activity_description || (row.message_count ? t('working') : t('starting'));
  else if (eventActivity(row)) activity = eventActivity(row);
  else if (row.last_assistant) activity = `💬 ${clip(extractMediaTags(row.last_assistant).text, 180)}`;
  else if (row.last_activity_description) activity = row.last_activity_description;
  const prompt = cleanPrompt(row.first_prompt);
  return {
    id: row.id,
    title: row.title || clip(prompt, 70) || t('newSession'),
    source: src,
    system: (SYSTEM_SOURCES.has(row.source) || isCronMirror(row)) && !board.data.created[row.id],
    column,
    autoColumn,
    override: !!overridden,
    running: autoColumn === 'doing' || ((!!paseoNote || wake || !!limit) && column === 'doing'),
    paseoNote,
    ...(limit ? { limit } : {}),
    paseo: agents.map(({ id, title, state, status, rel, account, kind, archived, pendingPermissions, createdAt, updatedAt, provider, match, via, successorOf, predecessorTitle, backgroundTasks }) => ({ id, title, state, status, rel, account, kind, archived, pendingCount: pendingPermissions?.length || 0, createdAt, updatedAt, ...(provider === 'hermes' ? { provider, match } : {}), ...(via && via !== 'transcript' ? { via } : {}), ...(successorOf ? { successorOf, predecessorTitle } : {}), ...(backgroundTasks ? { backgroundTasks } : {}) })),
    activity: clip(activity, 220),
    initialPrompt: clip(prompt, 400),
    createdAt: row.started_at,
    updatedAt: Math.max(row.last_activity_at || row.started_at || 0, (lv?.at || 0) / 1000),
    messageCount: row.message_count,
    test: !!board.data.test[row.id] || /^TEST\b/.test(row.title || ''),
    pending,
    label: labels.labelOf(row),
    agent: row.agent || store.ownerOf(row.id),
    ...(quick.has(row.id) ? { quick: true } : {}),
  };
}

function draftCard(d) {
  return {
    id: d.id,
    title: d.title || clip(d.text, 70) || t('newTask'),
    source: 'kanban',
    system: false,
    column: 'new',
    autoColumn: 'new',
    override: false,
    running: false,
    draft: true,
    activity: t('draftNotStarted'),
    initialPrompt: clip(d.text || (d.audio ? t('voiceMessage') : ''), 400),
    createdAt: d.createdAt,
    updatedAt: d.createdAt,
    messageCount: 0,
    test: !!d.test,
    ...(d.model ? { model: d.model } : {}),
    label: d.label && (d.label === DEFAULT_LABEL || labels.byId(d.label)) ? d.label : DEFAULT_LABEL,
    agent: agentChoice(d.agent),
    pending: [],
    paseo: [],
    paseoNote: '',
  };
}

function cardById(id) {
  if (id.startsWith('draft:')) return board.data.drafts[id] ? draftCard(board.data.drafts[id]) : null;
  const row = store.getSession(id);
  return row && !isEmptyShell(row) ? toCard(row) : null;
}

// ---------- SSE ----------
// hello (bootId, build) on connect and a ping every 15 s: clients detect dead streams and resync (src/live.mjs).
const sse = new LiveStream({ build: cfg.ui ? buildReader(WEB_DIST) : () => null });
function broadcast(event, data) { sse.broadcast(event, data); }
// A board card as `session`; a Chat-tab session as `quick`, with its thread line, never on the board (ADR 0022).
const emitCard = (card) => (card.quick ? broadcast('quick', quickItem(card)) : broadcast('session', card));
const pushTimers = new Map();
// Cards whose column only changes with time (cron shells that never ran, idle -> done) get re-checked.
const timeWatch = new Map(); // id -> last pushed column
function pushCard(id, now = false) {
  const send = () => {
    pushTimers.delete(id);
    const card = cardById(id);
    if (card) {
      observeCard(card);
      // A Chat-tab session goes to the feed only, with its thread line (ADR 0022).
      emitCard(card);
      if (card.autoColumn === 'doing' && card.system) timeWatch.set(id, card.column);
    } else if (timeWatch.has(id)) {
      timeWatch.delete(id);
      broadcast('removed', { id });
    }
  };
  if (now) { clearTimeout(pushTimers.get(id)); send(); return; }
  if (!pushTimers.has(id)) pushTimers.set(id, setTimeout(send, 350));
}

gateway.on('status', (ok) => {
  console.log(`gateway ${ok ? 'connected' : 'disconnected'}`);
  broadcast('gateway', { connected: ok });
  if (ok) syncBereich().catch((err) => console.warn(`bereich: ${err.message}`)).finally(() => labels.refresh());
});
// Another agent of the Bereich connected: its labels are brought in line, its chats reach the board.
gateway.on('peer', (name, ok) => {
  console.log(`agent ${name} ${ok ? 'connected' : 'disconnected'}`);
  broadcast('agents', {});
  if (ok) labels.refresh();
});
// Labels and Bereiche changed in Hermes itself (the desktop app, `hermes project …`) show up within half a minute.
setInterval(() => syncBereich().catch(() => {}).finally(() => labels.refresh()), 30000);
gateway.on('log', (m) => console.log(m));
gateway.on('event', (ev) => {
  const id = ev.session_id;
  if (ev.type === 'sessions.changed') { poll(); return; }
  if (ev.type === 'groups.changed') { broadcast('groups', { roomIds: ev.payload?.room_ids || null }); return; }
  if (!id) return;
  const lv = getLive(id);
  const p = ev.payload || {};
  lv.at = Date.now();
  if (ev.execution_generation != null) lv.generation = ev.execution_generation;
  switch (ev.type) {
    case 'message.start':
      lv.running = true; lv.activity = t('thinking'); lv.retryLimit = null; break;
    case 'reasoning.delta':
      lv.running = true; if (!/^🔧/.test(lv.activity)) lv.activity = t('thinking'); break;
    case 'thinking.delta':
    case 'status.update': {
      // Hermes waits inside the turn for a rate limit ("rate limited — resets in …, retrying"): blocked.
      const r = hermesRetryLimit(p.text);
      if (!r) { if (ev.type === 'thinking.delta') return; break; }
      lv.running = true; lv.retryLimit = r; lv.activity = `⏳ ${clip(r.text, 160)}`;
      break;
    }
    case 'message.delta':
      lv.running = true; lv.activity = t('writing'); lv.retryLimit = null;
      if (p.text) broadcast('delta', { id, text: p.text });
      break;
    case 'tool.start':
      lv.running = true; lv.retryLimit = null;
      lv.activity = `🔧 ${p.name}${p.preview ? `: ${clip(p.preview, 140)}` : ''}`;
      broadcast('message', { id, message: { role: 'tool', toolName: p.name, summary: clip(p.preview, 140), text: '', ts: Date.now() / 1000, live: true } });
      break;
    case 'tool.complete':
      lv.activity = `✓ ${p.name}${p.summary ? `: ${clip(p.summary, 140)}` : ''}`; break;
    case 'message.complete':
      lv.running = false; lv.activity = p.error ? `⚠️ ${clip(p.error, 160)}` : '';
      lv.error = p.error ? { at: Date.now(), text: clip(p.error, 300) } : null;
      lv.retryLimit = null;
      // Hermes' own credentials all hit a limit (it rotates within its pool and retries before a turn
      // fails); a turn without one ends it. Stored: the gateway does not replay it after a restart.
      limitStore.setHermesLimit(id, hermesLimit(p));
      for (const k of lv.prompts.keys()) settledElsewhere(k, 'expired');
      lv.prompts.clear(); // a finished turn has no open prompts (late *.settled may never come)
      pushInbox();
      setTimeout(() => { broadcast('reload', { id, final: true }); pushCard(id, true); }, 300);
      return;
    case 'approval.request':
    case 'clarify.request':
      if (p.prompt_id) {
        const pr = { kind: ev.type.split('.')[0], ...p, at: Date.now() };
        lv.prompts.set(p.prompt_id, pr);
        recordRequest(id, pr);
      }
      broadcast('reload', { id, final: false });
      break;
    case 'approval.settled':
    case 'clarify.settled':
      lv.prompts.delete(p.prompt_id);
      settledElsewhere(p.prompt_id);
      break;
    case 'approval.cancelled':
      for (const [k, v] of lv.prompts) if (v.kind === 'approval') { lv.prompts.delete(k); settledElsewhere(k, 'cancelled'); }
      break;
    case 'session.title':
    case 'session.info':
      break;
    default:
      return;
  }
  pushCard(id);
});

gateway.on('snapshot', (id, snap) => {
  const lv = getLive(id);
  if (snap?.execution_generation != null) lv.generation = snap.execution_generation;
  if (typeof snap?.running === 'boolean') lv.running = snap.running;
  setPrompts(id, snap?.prompts);
  for (const pr of lv.prompts.values()) recordRequest(id, pr);
  pushCard(id);
});

// Follow running interactive sessions so their approval/clarify prompts reach the board,
// even when they were started in Slack or the desktop app. Bounded, oldest dropped first.
let followed = [];
function follow(id) {
  if (!gateway.connected || gateway.subscribed.has(id)) return;
  gateway.resume(id).catch((err) => console.warn(`resume ${id}: ${err.message}`));
  followed.push(id);
  while (followed.length > 60) {
    const old = followed.shift();
    if (old !== openFollow) { gateway.subscribed.delete(old); gateway.detach(old).catch(() => {}); }
  }
}
let openFollow = null;

// ---------- DB poll (sessions from Slack, cron, desktop appear live) ----------
let lastMark = store.watermark();
let lastIds = store.maxIds();
function poll() {
  try {
    const mark = store.watermark();
    if (mark === lastMark) return;
    const changed = store.changedSince(lastIds.msg, lastIds.act, lastIds);
    const prevIds = lastIds;
    lastMark = mark;
    lastIds = store.maxIds();
    if (PASEO_ON) for (const sid of scanPaseoRefs()) changed.push(sid);
    for (const sid of hermesAgents.scan()) changed.push(sid);
    // A child session that changed (subagent row, terminal run) updates its chat's card.
    for (const id of [...changed]) {
      const parent = hermesAgents.parentOf(id);
      if (parent) changed.push(parent);
    }
    for (const id of new Set(changed)) {
      const row = store.getSession(id);
      if (row && (row.admitted || row.leased) && !SYSTEM_SOURCES.has(row.source)) follow(id);
      reconcileOutbox(id);
      pushCard(id);
      broadcast('reload', { id, final: false, sinceMsg: store.cursorFor(id, prevIds) });
    }
  } catch (err) { console.error('poll', err.message); }
}
setInterval(poll, 1500);
setInterval(() => {
  // Pushed again once the wake answer flips (a notice injected, a turn that started, a stale file).
  freshWake(true);
  watchWake();
}, 2000);
setInterval(() => {
  for (const [id, sig] of childWatch) {
    const kids = hermesAgents.agentsFor(id);
    if (kids.map((a) => `${a.id}=${a.state}`).join(',') !== sig) pushCard(id, true);
  }
}, 5000);
setInterval(() => {
  for (const [id, col] of timeWatch) {
    const card = cardById(id);
    if (!card) { timeWatch.delete(id); broadcast('removed', { id }); continue; }
    if (card.column !== col) { broadcast('session', card); }
    if (card.autoColumn !== 'doing') timeWatch.delete(id); else timeWatch.set(id, card.column);
  }
}, 15000);

// ---------- thread ----------
// Default window for a freshly opened thread: enough to feel complete without paying for a full
// long-chat re-render. Also the page size for each "load older" fetch.
const THREAD_PAGE_SIZE = 60;

/** The whole transcript (the Chat tab's thread line, ADR 0022). The thread view loads it in pages. */
function threadMessages(id) {
  return mapRows(id, store.messages(id));
}

// Newest-first window, for the thread view (so a long chat opens instantly) and for scrolling further
// back. `beforeId` omitted = the live tail (also merges outbox/queued-FIFO entries not in the
// transcript yet); given = a purely historical older page, nothing pending to merge there.
// `aroundId` (a search hit older than the latest window): from just before it up to the newest row.
function threadMessagesPage(id, { beforeId, limit = THREAD_PAGE_SIZE, aroundId } = {}) {
  let page = store.messagesPage(id, { beforeId, limit });
  if (aroundId && !beforeId && page.hasMore && page.rows.length && page.rows[0].id > aroundId) page = store.messagesAround(id, aroundId);
  const { rows, hasMore } = page;
  // Only the rows before the page decide which earlier user row owns older media and which tool calls
  // the page's Paseo rows refer to.
  const first = hasMore && rows.length ? rows[0].id : null;
  return { messages: mapRows(id, rows, { live: !beforeId, firstId: first }), hasMore };
}

/**
 * Transcript rows -> thread messages. `firstId` (a page that does not start at the beginning): media
 * uploaded before the last user row ahead of the page belong to that row, not to one in the page, and
 * Paseo tool rows whose call was made on an earlier page get it looked up.
 */
function mapRows(id, rows, { live = true, firstId = null } = {}) {
  const floor = firstId ? store.lastUserIdBefore(id, firstId) ?? -Infinity : -Infinity;
  const media = (board.data.media[id] || []).filter((m) => m.afterMsgId >= floor);
  const queued = new Map(outbox.forSession(id).filter((e) => e.rowId).map((e) => [e.rowId, e]));
  const calls = new Map(); // tool_call_id -> [{ name, args }], for Paseo items
  if (firstId && PASEO_ON) {
    const defined = new Set(rows.filter((r) => r.role === 'assistant' && r.tool_calls).flatMap((r) => [...callsOf(r.tool_calls).keys()]));
    for (const r of rows) {
      if (r.role !== 'tool' || !r.tool_call_id || defined.has(r.tool_call_id) || !PASEO_ACTIONS[paseoTool(r.tool_name)]) continue;
      defined.add(r.tool_call_id);
      const json = store.toolCallsFor(id, r.tool_call_id, firstId);
      if (json) for (const [k, v] of callsOf(json)) if (k === r.tool_call_id) calls.set(k, v);
    }
  }
  const seenCalls = new Map();
  const out = [];
  // Hermes' own child agents, inline right after the message that started them (live state: the chips).
  const kids = new Map();
  for (const a of hermesAgents.agentsFor(id)) kids.set(a.msgId, [...(kids.get(a.msgId) || []), a]);
  let after = null;
  for (const r of rows) {
    if (after) { out.push(...after); after = null; }
    if (r.display_kind === 'hidden') continue;
    if (r.role === 'assistant' && kids.has(r.id)) {
      after = kids.get(r.id).sort((a, b) => a.callId.localeCompare(b.callId) || a.index - b.index).map((a, i) => ({
        id: r.id, key: `h${r.id}.${i}`, role: 'paseo', text: '', ts: r.timestamp,
        paseo: { action: 'create', ref: a.id, agentId: a.id, title: a.title, account: a.profile, provider: 'hermes', kind: a.kind },
      }));
    }
    if (r.role === 'assistant' && r.tool_calls) for (const [k, v] of callsOf(r.tool_calls)) calls.set(k, v);
    if (r.role === 'tool' && PASEO_ON) {
      // Paseo agent started / messaged / archived here: an inline card with live state (src/paseo-calls.mjs).
      const item = paseoItem(r, calls, seenCalls);
      if (item) {
        const agentId = paseo.resolve(item.ref) || (UUID.test(item.ref) && item.ref.length === 36 ? item.ref : null);
        if (agentId && !paseo.agents.has(agentId)) paseo.ensure(agentId);
        out.push({ id: r.id, role: 'paseo', text: '', ts: r.timestamp, paseo: { ...item, agentId } });
        continue;
      }
    }
    if (r.role === 'tool') {
      const msg = { id: r.id, role: 'tool', toolName: r.tool_name || 'Tool', text: clip(r.content, 4000), ts: r.timestamp };
      const found = fileInfos(id, fileRefKeys(r.content));
      if (found.length) msg.files = found;
      out.push(msg);
      continue;
    }
    if (r.role === 'assistant' && !String(r.content || '').trim()) continue;
    if (r.role === 'user') {
      const p = parseUserMessage(r.content, { kind: r.display_kind, meta: r.display_metadata });
      if (p.type === 'event') {
        out.push({ id: r.id, role: 'event', text: p.text, ts: r.timestamp, event: p.event });
        continue;
      }
      const msg = { id: r.id, role: 'user', text: p.text, ts: r.timestamp, attachments: [], meta: p.meta };
      if (p.steer) msg.steer = true;
      if (p.threadContext) msg.threadContext = clip(p.threadContext, 6000);
      // Images, audio and documents Hermes stored for this turn are referenced by path in the text.
      for (const f of p.files) msg.attachments.push(fileAttachment(f, id));
      const hasImage = p.files.some((f) => f.kind === 'image');
      for (let i = media.length - 1; i >= 0; i--) {
        if (r.id > media[i].afterMsgId) {
          if (!(hasImage && media[i].kind === 'image')) msg.attachments.push(media[i]);
          media.splice(i, 1);
        }
      }
      // Still in Hermes' busy queue (accepted, runs after the current turn).
      if (queuedRow(r)) {
        const e = queued.get(r.id);
        msg.outbox = { id: e?.id || null, status: e?.status === 'lost' ? 'lost' : 'queued', mode: 'queued' };
      }
      out.push(msg);
      continue;
    }
    const msg = { id: r.id, role: r.role, text: r.content, ts: r.timestamp, attachments: [] };
    // Files Hermes sends along with a reply (Slack shows them as attachments); only these exact files
    // become readable through /api/hermes-file, nothing else in their directories.
    const { text, paths } = extractMediaTags(msg.text);
    msg.text = text;
    for (const file of paths) msg.attachments.push(fileAttachment({ kind: mediaKind(file), path: file }, id));
    // Paths and file:// links in the reply: chips for the ones that exist and may be opened.
    const found = fileInfos(id, fileRefKeys(text));
    if (found.length) msg.files = found;
    out.push(msg);
  }
  if (after) out.push(...after);
  if (!live) return out;
  // Sent from the board, not in the transcript yet (see src/outbox.mjs).
  const entries = outbox.forSession(id);
  for (const e of entries) {
    if (e.rowId && rows.some((r) => r.id === e.rowId)) continue;
    out.push({ role: 'user', text: e.text, ts: e.ts, attachments: e.attachments || [], outbox: { id: e.id, status: e.status, mode: e.mode, error: e.error } });
  }
  // Waiting in Hermes' FIFO from another client (Slack, desktop app): shown, not editable here.
  const mine = new Set(entries.map((e) => e.admissionId).filter(Boolean));
  for (const a of store.admissions(id)) {
    if (a.status !== 'queued' || mine.has(a.admission_id) || !a.text) continue;
    const p = parseUserMessage(a.text);
    if (p.type === 'event') continue;
    out.push({ role: 'user', text: p.text, meta: p.meta, attachments: [], outbox: { id: null, status: 'queued' } });
  }
  return out;
}

// A file referenced by path in a transcript: images through the image resolver, audio only as this
// exact file (like MEDIA attachments), anything else as a file card that opens the preview when the
// file may be opened (src/file-access.mjs), else just by name.
function fileAttachment(f, sessionId) {
  const asFile = () => {
    const info = fileInfo(sessionId, f.path, { explicit: true });
    return { kind: 'file', name: f.name || path.basename(f.path), ...(info && { file: info }) };
  };
  if (f.kind === 'file') return asFile();
  if (f.kind === 'audio') {
    const resolved = real(f.path);
    if (!resolved || mediaKind(f.path) !== 'audio') return asFile();
    mediaFiles.add(resolved);
  } else if (f.kind !== 'image') {
    return asFile();
  } else {
    const resolved = real(f.path);
    if (resolved) mediaFiles.add(resolved);
  }
  return { kind: f.kind, url: `/api/hermes-file?path=${encodeURIComponent(f.path)}` };
}

// ---------- files a chat mentions ----------
// Every path a session's transcript mentions (key as written → attached with MEDIA / by the user, i.e.
// allowed outside the file roots). Rebuilt when the transcript grows.
const sessionRefCache = new Map();
function sessionRefs(id) {
  const row = store.getSession(id);
  if (!row) return null;
  const stamp = `${row.last_msg_id}:${row.message_count}`;
  const hit = sessionRefCache.get(id);
  if (hit?.stamp === stamp) return hit.keys;
  const keys = new Map();
  for (const r of store.messages(id)) {
    const text = String(r.content || '');
    if (r.role === 'user') {
      for (const f of parseUserMessage(text, { kind: r.display_kind, meta: r.display_metadata }).files || []) if (f.path) keys.set(f.path, true);
    } else if (r.role === 'assistant') {
      for (const p of extractMediaTags(text).paths) keys.set(p, true);
    }
    for (const k of fileRefKeys(r.role === 'assistant' ? extractMediaTags(text).text : text)) if (!keys.has(k)) keys.set(k, false);
  }
  if (sessionRefCache.size > 200) sessionRefCache.delete(sessionRefCache.keys().next().value);
  sessionRefCache.set(id, { stamp, keys });
  return keys;
}

const fileUrl = (sessionId, key) => `/api/sessions/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(key)}`;
/** What the UI gets for an allowed file (shared/types.ts FileInfo), or null. */
function fileInfo(sessionId, key, { explicit = false } = {}) {
  const f = files.resolve(key, { explicit });
  if (!f) return null;
  return { key, path: f.path, name: f.name, size: f.size, mtime: Math.floor(f.mtimeMs / 1000), mime: f.mime, url: fileUrl(sessionId, key), preview: files.previewable(f) };
}
const fileInfos = (sessionId, keys) => keys.map((k) => fileInfo(sessionId, k)).filter(Boolean);

// ---------- sending ----------
async function sendPrompt(id, { text = '', images = [], audio = null }) {
  const row = store.getSession(id);
  const afterMsgId = row?.last_msg_id || 0;
  const attachments = [];
  const media = (board.data.media[id] ||= []);
  for (const img of images) {
    media.push({ afterMsgId, kind: 'image', url: board.saveMedia(id, img) });
    attachments.push(await gateway.uploadImage(img, id));
  }
  let body = text;
  let voice = null; // what happened to the voice message, reported back to the client
  if (audio) {
    const url = board.saveMedia(id, { ...audio, name: 'voice' });
    media.push({ afterMsgId, kind: 'audio', url });
    let transcript = '';
    let error = '';
    const t0 = Date.now();
    try {
      const res = await gateway.transcribe(audio);
      transcript = res.ok !== false ? (res.transcript || '').trim() : '';
      if (!transcript) {
        error = res.ok === false ? String(res.error || res.detail || 'transcription failed') : 'empty transcript';
        console.warn('transcribe: empty', JSON.stringify(res).slice(0, 200));
      }
    } catch (err) { error = err.message; console.warn('transcribe failed:', err.message); }
    voice = { transcribed: !!transcript, ms: Date.now() - t0, ...(error ? { error: clip(error, 300) } : {}) };
    if (transcript) body = body ? `${body}\n\n🎙 ${transcript}` : transcript;
    else {
      const file = board.mediaPath(...url.split('/').slice(-2).map(decodeURIComponent));
      body = `${body ? `${body}\n\n` : ''}${t('voiceNotTranscribed', { file })}`;
    }
  }
  board.save();
  const lv = getLive(id);
  // Mid-turn the message waits in Hermes' queue: keep showing what the running turn does.
  if (!sessionRunning(id, row)) {
    lv.running = true;
    lv.activity = t('started');
  }
  lv.at = Date.now();
  // A new turn always releases a manual column (incl. Done).
  delete board.data.overrides[id];
  const sent = body || t('seeAttachment');
  // Kept until Hermes writes the message to the transcript (mid-turn messages land there late, or never).
  const afterSeq = store.admissions(id, 1).at(-1)?.seq || 0;
  const entry = outbox.add(id, { text: sent, afterMsgId, afterSeq, attachments: media.filter((x) => x.afterMsgId === afterMsgId) });
  let admission;
  try {
    admission = await gateway.submit(id, { text: sent, attachments, voice: !!audio });
  } catch (err) {
    outbox.update(entry.id, { status: 'failed', error: err.message });
    broadcast('reload', { id, final: false });
    throw err;
  }
  // queued (+ admission_id) = after the running turn, in Hermes' FIFO; streaming = started a turn now;
  // redirected / steered = into the running turn (sessions the desktop backend runs itself).
  outbox.update(entry.id, { status: 'waiting', mode: admission?.status || null, ...(admission?.admission_id ? { admissionId: admission.admission_id } : {}) });
  if (admission?.execution_generation != null) lv.generation = admission.execution_generation;
  reconcileOutbox(id);
  pushCard(id, true);
  broadcast('reload', { id, final: false });
  return { body, admission, voice, entry: outbox.get(entry.id) || { ...entry, status: 'delivered' } };
}

function sessionRunning(id, row = store.getSession(id)) {
  const lv = live.get(id);
  return lv?.running === true || (!!(row?.admitted || row?.leased) && lv?.running !== false);
}

function reconcileOutbox(id) {
  const open = outbox.forSession(id);
  if (!open.length) return false;
  const since = Math.min(...open.map((e) => e.afterMsgId ?? 0));
  const changed = outbox.reconcile(id, store.userRowsSince(id, since), store.admissions(id), sessionRunning(id));
  if (changed) broadcast('reload', { id, final: false });
  return changed;
}
// Sessions with open entries are re-checked even when nothing changes in state.db ("lost" after a Stop).
setInterval(() => {
  for (const id of new Set(outbox.list.map((e) => e.sessionId))) {
    try { reconcileOutbox(id); } catch (err) { console.error('outbox', err.message); }
  }
}, 5000);

// model.options probes providers and can take seconds: one answer serves every picker for 45 s, and
// concurrent requests share one gateway call (models.mjs).
const newModelOptions = () => cachedModelOptions(async () => pickerOptions(await gateway.modelOptions()));
let modelOptionsCached = newModelOptions();

// A new chat's label (ADR 0024): Default, or a Hermes project of the active profile; anything else is refused.
function labelChoice(label) {
  if (!label || label === DEFAULT_LABEL) return DEFAULT_LABEL;
  if (!labels.byId(label)) throw Object.assign(new Error('unknown label'), { status: 400 });
  return label;
}
// The agent a new chat goes to: one of the Bereich, else its lead.
const agentChoice = (agent) => (agent && store.agents.includes(agent) ? agent : store.lead);
// The folder a chat of this label runs in, which links it to the Hermes project (of its agent) for good.
function labelPlace(label, agent) {
  const project = label === DEFAULT_LABEL ? null : labels.projectFor(label, agent);
  const cwd = project ? (project.primary_path || project.folders?.[0]?.path) : null;
  if (cwd) fs.mkdirSync(cwd, { recursive: true });
  return project ? { cwd, projectId: project.id } : {};
}

async function startSession({ title, text, images = [], audio = null, test = false, model, provider, label, agent }) {
  agent = agentChoice(agent);
  const place = labelPlace(labelChoice(label), agent);
  const stamp = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const base = clip(String(title || text || t('voiceTitle')).replace(/^TEST\b\s*[·:]?\s*/i, ''), 40);
  const finalTitle = test ? `TEST · ${base} · ${stamp}` : title || undefined;
  const { id } = await gateway.createSession({ title: finalTitle, ...(agent === store.lead ? modelChoice({ model, provider }) : {}), ...place, agent });
  board.data.created[id] = Date.now();
  if (test) board.data.test[id] = true;
  board.save();
  pushCard(id, true); // shows up in "New Task" first
  // Submit right after so the card visibly travels New Task -> Doing.
  setTimeout(() => sendPrompt(id, { text, images, audio }).catch((err) => {
    getLive(id).activity = `⚠️ ${err.message}`;
    getLive(id).running = false;
    pushCard(id, true);
  }), 600);
  return id;
}

// A chat that is only created (New Task): it starts when the user sends it. Also what plugins get
// (ctx.hermes.chat), so text built from outside content reaches an agent only after the user saw it.
function createDraft({ title = '', text = '', test = false, images = [], audio = null, model, provider, label, agent }) {
  const id = `draft:${crypto.randomUUID()}`;
  const d = { id, title, text, test, ...modelChoice({ model, provider }), label: labelChoice(label), agent: agentChoice(agent), createdAt: Date.now() / 1000, images: [], audio: null };
  for (const img of images) d.images.push({ type: img.type, name: img.name, url: board.saveMedia(id, img) });
  if (audio) d.audio = { type: audio.type, name: 'voice', url: board.saveMedia(id, { ...audio, name: 'voice' }) };
  board.data.drafts[id] = d;
  board.save();
  const card = draftCard(d);
  broadcast('session', card);
  return card;
}

// ---------- Chat tab (ADR 0022) ----------
// The profile the feed belongs to: the active one (ADR 0024).
const profileView = () => ({ id: activeProfile.name, label: activeProfile.name === 'default' ? 'Default' : activeProfile.name });

/** A feed entry (shared/types.ts QuickChat): the card, the first message and its thread line. */
function quickItem(card) {
  const s = threadSummary(threadMessages(card.id));
  const m = s.message;
  const q = quick.get(card.id);
  return {
    ...card,
    quick: true,
    message: { text: m?.text ?? q?.text ?? card.initialPrompt, ts: m?.ts ?? q?.createdAt ?? card.createdAt, attachments: m?.attachments || [], ...(m?.outbox ? { outbox: m.outbox } : {}) },
    replies: s.replies,
    lastReplyAt: s.lastReplyAt,
    participants: s.participants,
  };
}

function quickFeed({ limit, before }) {
  const { ids, nextCursor } = quick.page({ limit, before });
  const rows = new Map(store.sessionsByIds(ids).map((r) => [r.id, r]));
  const items = ids.map((id) => rows.get(id)).filter(Boolean).map((row) => quickItem(toCard(row)));
  return { items, nextCursor };
}

// One message = one session: marked before its first turn, so no poll ever shows it as a board card.
async function startQuick({ text = '', images = [], audio = null, model, provider }) {
  const { id } = await gateway.createSession(modelChoice({ model, provider }));
  quick.add(id, { text: String(text || '').slice(0, 4000) });
  try { await sendPrompt(id, { text, images, audio }); } catch (err) {
    // Stays in the feed with the message marked as failed ("send again" in the thread).
    console.warn(`quick ${id}: ${err.message}`);
  }
  return id;
}

async function startDraft(draftId) {
  const d = board.data.drafts[draftId];
  if (!d) throw new Error('draft not found');
  const loadMedia = (m) => m && { type: m.type, name: m.name, data: fs.readFileSync(board.mediaPath(...m.url.split('/').slice(-2).map(decodeURIComponent))).toString('base64') };
  const id = await startSession({ title: d.title, text: d.text, test: d.test, ...modelChoice(d), label: d.label && labels.byId(d.label) ? d.label : DEFAULT_LABEL, agent: d.agent, images: (d.images || []).map(loadMedia), audio: loadMedia(d.audio) });
  delete board.data.drafts[draftId];
  board.save();
  broadcast('removed', { id: draftId });
  return id;
}

// ---------- inbox + notifications (across all chats) ----------
// Open requests ("needs you") are derived live: Hermes approvals/clarify questions of every followed
// session, and Paseo agents with a pending permission. The history (data/inbox.json) records what
// happened: requests and how they were answered, finished turns, errors, Paseo agents done/failed.
const truncate = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s || '');
const sessionTitle = (sid) => {
  const row = sid && store.getSession(sid);
  return row ? (row.title || clip(cleanPrompt(row.first_prompt), 70) || t('newSession')) : null;
};
// The chat an agent belongs to: the one that started it, else one that steers it, else any.
function chatOfAgent(agentId) {
  let best = null;
  for (const sid of sessionsOfAgent(agentId)) {
    for (const [ref, link] of sessionAgents.get(sid) || []) {
      if (ref !== agentId && !agentId.startsWith(ref)) continue;
      const rel = linkRel(link, paseo.view(agentId).createdAt);
      if (rel && !detachedFrom(sid, agentId) && (!best || REL_RANK[rel] > REL_RANK[best.rel])) best = { sid, rel };
    }
  }
  for (const sid of agentRoots.get(agentId) || []) {
    const l = links.bySession.get(sid)?.get(agentId);
    if (l && !detachedFrom(sid, agentId) && (!best || REL_RANK[l.rel] > REL_RANK[best.rel] || l.via === 'manual')) best = { sid, rel: l.rel };
  }
  return best?.sid || null;
}

function openItems() {
  const out = [];
  for (const [sid, lv] of live) {
    if (!lv.prompts?.size) continue;
    const title = sessionTitle(sid);
    if (!title) continue;
    for (const pr of lv.prompts.values()) {
      out.push({ key: `req:${pr.prompt_id}`, source: 'hermes', kind: pr.kind, sessionId: sid, title, at: (pr.at || Date.now()) / 1000, prompt: promptView(pr), ...(quick.has(sid) ? { quick: true } : {}) });
    }
  }
  if (paseo.connected) {
    for (const [id, a] of paseo.agents) {
      if (a.archivedAt || !(a.pendingPermissions || []).length) continue;
      const v = paseo.view(id);
      const sid = chatOfAgent(id);
      for (const perm of v.pendingPermissions) {
        if (!perm.id) continue;
        const seen = inbox.get(`perm:${perm.id}`);
        out.push({
          key: `perm:${perm.id}`, source: 'paseo', kind: 'permission', sessionId: sid, title: sid ? sessionTitle(sid) : null, ...(quick.has(sid) ? { quick: true } : {}),
          at: seen?.at || Date.parse(a.updatedAt || '') / 1000 || Date.now() / 1000,
          agent: { id, title: v.title, account: v.account, cwd: v.cwd, deepLink: v.deepLink },
          permission: perm,
          canRespond: paseo.canRespond,
        });
      }
    }
  }
  return out.sort((a, b) => b.at - a.at);
}
const badgeCount = () => openItems().length + inbox.unread();
let inboxTimer = null;
function pushInbox() {
  clearTimeout(inboxTimer);
  inboxTimer = setTimeout(() => broadcast('inbox', { open: openItems(), unread: inbox.unread() }), 150);
}
inbox.on('item', (item) => { broadcast('inbox-item', item); pushInbox(); });

// Push to the paired devices' browsers. The payload carries no content: chat title + what happened.
function notify(ev) {
  if (!push) return;
  push.notify({ ...ev, badge: badgeCount() }).catch((err) => console.warn('push', err.message));
}

// Automations (cron runs, webhook runs, POST /api/notify): one push per entry, under the switch of its
// kind (failures: automationErrors; notify: notify; reports: automations). Title = group, body = the
// entry's one-line title. A tap opens the run's chat when there is one, else the entry in the inbox.
function notifyAutomation(item, { repeat = false } = {}) {
  if (!item) return;
  const failed = item.status === 'error';
  const title = truncate(item.title || item.text || '', 120);
  const body = failed ? t('nAutomationFailed', { title }) : title;
  notify({
    category: failed ? 'automationErrors' : item.source === 'notify' ? 'notify' : 'automations',
    source: item.source, title: item.group || item.source,
    body: repeat && item.repeat > 1 ? t('nAutomationRepeat', { title: body, n: item.repeat }) : body,
    tag: `auto:${item.source}:${item.group || ''}`,
    url: item.sessionId ? `#/board/${encodeURIComponent(item.sessionId)}` : `#/inbox/item/${encodeURIComponent(item.id)}`,
    ttl: 86400,
  });
}

// Cron and webhook runs that reported something (read-only on Hermes' files, src/automations.mjs).
const newAutomations = () => (cfg.automations.enabled
  ? new Automations({ hermesHome: profileHome, dataDir: profileData(), store, inbox, backfillHours: cfg.automations.backfillHours, ignore: cfg.automations.ignore, onItem: notifyAutomation, log: (s) => console.warn(s) })
  : null);
let automations = newAutomations();
if (automations) {
  const scan = () => { const n = automations.scan(); if (n) pushInbox(); };
  setTimeout(scan, 2000);
  setInterval(scan, cfg.automations.intervalS * 1000);
}

// Plugins (src/plugins/, ADR 0015): bundled first-party plugins, switched on in Settings → Plugins.
const plugins = await createPluginHost({
  cfg, broadcast, inbox, notify, gateway,
  createDraft: ({ title, text }) => createDraft({ title: title || '', text }).id,
});

function recordRequest(sid, pr) {
  if (!pr?.prompt_id || inbox.has(`req:${pr.prompt_id}`)) return;
  const title = sessionTitle(sid) || t('newSession');
  const v = promptView(pr);
  const item = inbox.add({
    id: `req:${pr.prompt_id}`, kind: pr.kind, source: 'hermes', sessionId: sid, title,
    text: truncate(pr.kind === 'approval' ? [v.description, v.command].filter(Boolean).join(' · ') : v.question, 400),
    ...(quick.has(sid) ? { quick: true } : {}),
  });
  pushInbox();
  if (!item) return;
  notify({
    category: 'approval', source: 'hermes', title, body: pr.kind === 'approval' ? t('nApproval') : t('nClarify'),
    tag: `req:${pr.prompt_id}`, url: `#/inbox/${encodeURIComponent(sid)}`, ttl: Math.max(60, Number(pr.timeout_s) || 300),
    ...(pr.kind === 'approval' && v.choices.includes('deny') ? {
      actions: [{ action: 'allow', title: t('nAllow') }, { action: 'deny', title: t('nDeny') }],
      confirm: { promptId: pr.prompt_id, allow: v.choices.find((c) => c !== 'deny') || 'once' },
    } : {}),
  });
}
// Answered in Slack/the desktop app, cancelled, or timed out. Our own answers are recorded first by
// /respond; the short delay lets that win when the settled event overtakes the HTTP response.
function settledElsewhere(promptId, how = 'elsewhere') {
  if (!promptId) return;
  setTimeout(() => { inbox.resolve(`req:${promptId}`, { by: how }); pushInbox(); }, 1500);
}

// T5: a Hermes chat counts as done only when Hermes' turn is over and none of the Paseo agents it
// started or steers is still running or waiting for a permission (same rule as the board's columns).
const busyState = new Map(); // sessionId -> boolean
function observeCard(card) {
  if (card.system || card.draft) return;
  const busy = card.running || card.pending.length > 0 || agentsBusy(card.paseo) || !!card.limit;
  const was = busyState.get(card.id);
  busyState.set(card.id, busy);
  if (!was || busy) return;
  const row = store.getSession(card.id);
  const lv = live.get(card.id);
  const failed = lv?.error && Date.now() - lv.error.at < 120000;
  const item = inbox.add({
    id: `${failed ? 'error' : 'done'}:${card.id}:${row?.last_msg_id ?? Date.now()}`,
    kind: failed ? 'error' : 'done', source: 'hermes', sessionId: card.id, title: card.title,
    text: truncate(failed ? lv.error.text : card.activity.replace(/^💬\s*/, ''), 300),
    ...(card.quick ? { quick: true } : {}),
  });
  if (item) notify({ category: failed ? 'error' : 'done', source: 'hermes', title: card.title, body: failed ? t('nError') : t('nDone'), tag: `chat:${card.id}`, url: `#/${card.quick ? 'chat' : 'board'}/${encodeURIComponent(card.id)}`, ttl: 86400 });
}

// Paseo agents: permission requested/resolved, turn finished, failed or hit a usage limit.
const agentPrev = new Map(); // agentId -> { state, perms: Set<requestId> }
const LIMIT_RE = /limit|quota|rate.?limit|usage|credit|overloaded|429/i;
function observeAgent(id) {
  const v = paseo.view(id);
  if (!v.known) return;
  const prev = agentPrev.get(id);
  const perms = new Set((v.pendingPermissions || []).map((p) => p.id).filter(Boolean));
  agentPrev.set(id, { state: v.state, perms });
  const sid = chatOfAgent(id);
  const title = v.title || id.slice(0, 8);
  const base = { source: 'paseo', agentId: id, agentTitle: title, sessionId: sid, title: sid ? sessionTitle(sid) : title, ...(quick.has(sid) ? { quick: true } : {}) };
  const url = sid ? `#/inbox/${encodeURIComponent(sid)}` : '#/inbox';
  let changed = false;
  if (perms.size && v.pendingPermissions.some((p) => p.id && !p.description && !p.command)) {
    paseo.permissionDetails(id).then((ok) => {
      if (!ok) return;
      for (const p of paseo.view(id).pendingPermissions || []) {
        const item = p.id && inbox.get(`perm:${p.id}`);
        const text = truncate([p.title || p.name, p.description, p.command].filter(Boolean).join(' · '), 400);
        if (item && item.text !== text) inbox.update(item.id, { text });
      }
      pushInbox();
    });
  }
  for (const p of v.pendingPermissions || []) {
    if (!p.id || prev?.perms.has(p.id)) continue;
    changed = true;
    const item = inbox.add({ ...base, id: `perm:${p.id}`, kind: 'permission', text: truncate([p.title || p.name, p.description, p.command].filter(Boolean).join(' · '), 400) });
    if (item) notify({ category: 'approval', source: 'paseo', title, body: t('nPaseoPermission'), tag: `perm:${p.id}`, url, ttl: 3600 });
  }
  for (const rid of prev?.perms || []) {
    if (perms.has(rid)) continue;
    changed = true;
    setTimeout(() => { inbox.resolve(`perm:${rid}`, { by: 'elsewhere' }); pushInbox(); }, 1500);
  }
  // Done only once nothing runs any more: a turn that ends with background tasks is not the end yet.
  if (prev && isBusyState(prev.state) && !isBusyState(v.state) && !v.archived) {
    const limit = v.state === 'error' && LIMIT_RE.test(v.lastError || '');
    const kind = v.state === 'error' ? (limit ? 'paseo-limit' : 'paseo-error') : (v.state === 'finished' || v.state === 'idle') ? 'paseo-done' : null;
    if (kind) {
      const item = inbox.add({ ...base, id: `${kind}:${id}:${v.updatedAt || Date.now()}`, kind, text: truncate(v.lastError || v.goal || '', 300) });
      if (item) notify({ category: kind === 'paseo-done' ? 'done' : 'error', source: 'paseo', title, body: t({ 'paseo-done': 'nPaseoDone', 'paseo-error': 'nPaseoError', 'paseo-limit': 'nPaseoLimit' }[kind]), tag: `agent:${id}`, url, ttl: 86400 });
    }
  }
  if (changed) pushInbox();
}

// ---------- projects = Hermes profiles (ADR 0024) ----------
const unsupported = (err) => err?.code === -32601 || /method not found|unknown method/i.test(err?.message || '');
const httpError = (status, message) => Object.assign(new Error(message), { status });
const needGateway = () => { if (!gateway.connected) throw httpError(503, 'Hermes gateway not connected'); };
const checkProfileName = (name) => { if (!PROFILE_NAME.test(String(name || ''))) throw httpError(400, 'profile names are lowercase letters, digits, - and _'); return String(name); };

// Every profile Hermes knows (profiles.list); without the gateway (or on an older one) the homes on disk.
// The rows (with their ui_meta) are kept: they decide the Bereiche (ADR 0025).
let profileRows = [];
let profilesSupported = false;
async function loadProfileRows() {
  let rows = null;
  let supported = true;
  if (gateway.connected) {
    try { rows = (await gateway.call('profiles.list', { include_sessions: false }, 15000))?.profiles || []; }
    catch (err) { if (unsupported(err)) supported = false; }
  }
  if (!rows) {
    if (supported && profileRows.length) return profileRows; // connection trouble: keep what we know
    let names = [];
    try { names = fs.readdirSync(path.join(HERMES_ROOT, 'profiles')).filter((n) => PROFILE_NAME.test(n) && fs.existsSync(path.join(HERMES_ROOT, 'profiles', n))); } catch { /* none */ }
    rows = ['default', ...names].map((name) => ({ name, is_default: name === 'default' }));
  }
  if (!supported) rows = rows.filter((r) => r.name === activeProfile.name);
  profilesSupported = supported;
  profileRows = rows;
  return rows;
}

async function profileList() {
  const rows = await loadProfileRows();
  return {
    supported: profilesSupported,
    active: activeProfile.name,
    bereich: bereich.id,
    profiles: rows.map((r) => ({ ...profileEntry(r, activeProfile.name), bereich: sectionOf(r)?.id || GENERAL })),
  };
}

// ---------- Bereiche (ADR 0025) ----------
// A Bereich is a Hermes Desktop bot section (ui_meta['hermes-bots'].sectionId/sectionName on each profile).
// Hermes UI keeps its own list too (data/bereiche.json): names of Bereiche without agents yet, and the lead.
const BEREICHE_FILE = path.join(cfg.dataDir, 'bereiche.json');
const savedBereiche = (() => { try { return JSON.parse(fs.readFileSync(BEREICHE_FILE, 'utf8')); } catch { return {}; } })();
const saveBereiche = () => { fs.writeFileSync(`${BEREICHE_FILE}.tmp`, JSON.stringify(savedBereiche, null, 2)); fs.renameSync(`${BEREICHE_FILE}.tmp`, BEREICHE_FILE); };
const bereichList = () => bereicheOf(profilesSupported ? profileRows : [{ name: activeProfile.name }], savedBereiche);
const bereichById = (id) => bereichList().find((b) => b.id === id) || null;

/**
 * Serves every agent of the active profile's Bereich: their state.db and gateway connections join the
 * lead's (src/agents.mjs). Labels follow; clients start over when the set of agents changed.
 */
async function syncBereich({ reload = true } = {}) {
  if (reload) await loadProfileRows();
  const b = bereichList().find((x) => x.agents.includes(activeProfile.name)) || { id: GENERAL, name: 'Allgemein', agents: [activeProfile.name] };
  const agents = [activeProfile.name, ...b.agents.filter((a) => a !== activeProfile.name && fs.existsSync(profileHomeOf(a)))];
  const changed = agents.join(',') !== store.agents.join(',') || b.id !== bereich.id || b.name !== bereich.name;
  bereich = { id: b.id, name: b.name, lead: activeProfile.name, agents };
  if (!changed) return;
  const peers = agents.slice(1);
  store.setPeers(new Map(peers.map((a) => [a, stateDbOf(profileHomeOf(a))])));
  gateway.setPeers(new Map(peers.map((a) => [a, profileHomeOf(a)])));
  lastMark = store.watermark();
  lastIds = store.maxIds();
  console.log(`bereich: ${b.name} (${agents.join(', ')})`);
  await labels.refresh();
  broadcast('profile', { active: activeProfile.name, bereich: b.id });
  markBots().then(loadProfileRows, () => {});
}

// A peer's connection comes up a moment after it joined the Bereich.
async function agentReady(name, ms = 10000) {
  for (const end = Date.now() + ms; !gateway.of(name)?.connected; await new Promise((r) => setTimeout(r, 100))) {
    if (Date.now() > end) throw httpError(503, `agent ${name} not connected`);
  }
}

// A profile's hermes-bots block with a change, written with Hermes' per-key revision check.
async function writeBotMeta(name, change) {
  const row = profileRows.find((r) => r.name === name);
  const meta = { ...(row?.ui_meta?.[BOTS_KEY] || {}), ...change };
  for (const k of Object.keys(meta)) if (meta[k] === undefined) delete meta[k];
  const rev = row?.ui_meta_revisions?.[BOTS_KEY];
  const r = await gateway.call('profiles.configure', { name, ui_meta: { [BOTS_KEY]: meta }, ...(rev != null ? { ui_meta_expected_revisions: { [BOTS_KEY]: rev } } : {}) }, 30000);
  if (r?.applied?.ui_meta_conflicts) throw httpError(409, 'the agent was changed elsewhere, try again');
}

/** Files an agent into a Bereich (GENERAL: none). The hermes-bots block stays: it turns on message_agent. */
async function assignBereich(name, id) {
  const target = id === GENERAL ? null : bereichById(id);
  if (id !== GENERAL && !target) throw httpError(404, 'Bereich not found');
  await loadProfileRows();
  await writeBotMeta(name, target ? { sectionId: target.id, sectionName: target.name } : { sectionId: undefined, sectionName: undefined });
  await syncBereich();
  broadcast('profiles', {});
}

// Agents that work together need Hermes' bot mode: a hermes-bots block on each (it enables message_agent).
async function markBots() {
  if (bereich.agents.length < 2 || !profilesSupported) return;
  for (const name of bereich.agents) {
    const row = profileRows.find((r) => r.name === name);
    if (row && !row.ui_meta?.[BOTS_KEY]) await writeBotMeta(name, { title: profileEntry(row, '').label }).catch((err) => console.warn(`bot mode ${name}: ${err.message}`));
  }
}

async function createBereich({ name }) {
  const n = String(name || '').trim().slice(0, 40);
  if (!n) throw httpError(400, 'name required');
  if (bereichList().some((b) => b.name.toLowerCase() === n.toLowerCase())) throw httpError(400, 'a Bereich with this name exists');
  const id = `sec-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  savedBereiche[id] = { name: n };
  saveBereiche();
  broadcast('profiles', {});
  return { id, name: n, agents: [], lead: null };
}

async function updateBereich(id, { name, lead }) {
  const b = bereichById(id);
  if (!b) throw httpError(404, 'Bereich not found');
  const entry = (savedBereiche[id] ||= { name: b.name });
  if (lead !== undefined) {
    if (!b.agents.includes(lead)) throw httpError(400, 'the lead must be an agent of the Bereich');
    entry.lead = lead;
  }
  if (name !== undefined && id !== GENERAL) {
    const n = String(name).trim().slice(0, 40);
    if (!n) throw httpError(400, 'name required');
    entry.name = n;
    for (const a of b.agents) await writeBotMeta(a, { sectionId: id, sectionName: n });
  }
  saveBereiche();
  await syncBereich();
  broadcast('profiles', {});
}

/** Its agents go back to Allgemein; their chats and labels stay with them. */
async function deleteBereich(id) {
  const b = bereichById(id);
  if (!b || id === GENERAL) throw httpError(id === GENERAL ? 400 : 404, id === GENERAL ? 'Allgemein cannot be deleted' : 'Bereich not found');
  for (const a of b.agents) await writeBotMeta(a, { sectionId: undefined, sectionName: undefined });
  delete savedBereiche[id];
  saveBereiche();
  await syncBereich();
  broadcast('profiles', {});
}

/** The switcher: work in another Bereich, led by its lead agent. */
async function activateBereich(id) {
  const b = bereichById(id);
  if (!b) throw httpError(404, 'Bereich not found');
  if (!b.lead) throw httpError(409, 'the Bereich has no agents yet');
  if (b.lead !== activeProfile.name) await activateProfile(b.lead);
  else await syncBereich({ reload: false });
}

/**
 * Switches the backend to another profile: its state.db, Hermes UI's own state for it (board, inbox, Chat
 * tab, limits; src/profiles.mjs dataDirOf) and a gateway connection with that profile's ticket. Everything
 * held in memory about the old profile's sessions is dropped; clients start over on the `profile` event.
 */
async function activateProfile(name) {
  const home = profileHomeOf(name);
  if (!fs.existsSync(home)) throw httpError(404, `profile ${name} not found`);
  if (name === activeProfile.name) return;
  if (!(await gateway.serves(home))) throw httpError(409, t('profileNotServed', { name }));
  for (const timer of pushTimers.values()) clearTimeout(timer);
  for (const m of [live, sessionAgents, agentSessions, pendingCreates, roots, agentRoots, labelSig, childWatch, timelineLimits, continuing, limitCards, pushTimers, timeWatch, sessionRefCache, busyState, agentPrev]) m.clear();
  followed = [];
  openFollow = null;
  paseoScanned = 0;
  links = { bySession: new Map(), predecessors: new Map(), missing: new Set() };
  linksDirty = true;
  wakeByRoot = new Map();
  wakeSig = '';
  profileHome = home;
  imageRoots[0] = path.join(home, 'cache');
  const dir = profileData(name);
  store.use(name, stateDbOf(home));
  for (const part of [board, quick, inbox, limitStore]) part.use(dir);
  hermesAgents = new HermesAgents({ store, hermesHome: HERMES_ROOT });
  hermesPool = new HermesPool({ hermesHome: home });
  automations = newAutomations();
  modelOptionsCached = newModelOptions();
  lastMark = store.watermark();
  lastIds = store.maxIds();
  labels.reset();
  activeProfile.set(name);
  console.log(`profile: ${name} (${home})`);
  await gateway.setProfileHome(home, name);
  hermesAgents.scan();
  if (PASEO_ON) scanPaseoRefs();
  bereich = { id: '', name: '', lead: name, agents: [name] };
  await syncBereich();
  pushInbox();
}

/** A new profile as a new project: name, optional description and logo; `setup` starts the guided setup chat in it. */
async function createProfile({ name, description = '', avatar = null, setup = false, bereich: into = bereich.id }) {
  needGateway();
  checkProfileName(name);
  if (fs.existsSync(homeOf(HERMES_ROOT, name)) || name === 'default') throw httpError(409, `profile ${name} exists`);
  await gateway.call('profiles.create', { name, ...(String(description).trim() ? { description: String(description).trim() } : {}) }, 120000)
    .catch((err) => { throw Object.assign(err, { status: err.code === 4062 || err.code === 4061 ? 400 : 502 }); });
  if (avatar) await gateway.call('profiles.set_asset', { name, asset: 'avatar', data: avatar }, 30000).catch((err) => console.warn(`avatar ${name}: ${err.message}`));
  // A new agent joins the Bereich it was made in, and gets its labels there.
  await gateway.serves(homeOf(HERMES_ROOT, name));
  await loadProfileRows();
  if (into && into !== GENERAL && bereichById(into)) await writeBotMeta(name, { sectionId: into, sectionName: bereichById(into).name });
  await syncBereich();
  broadcast('profiles', {});
  if (!setup) return { name };
  if (!bereich.agents.includes(name)) await activateProfile(name);
  else await agentReady(name);
  const about = String(description).trim() ? t('setupAbout', { text: String(description).trim() }) : '';
  const sessionId = await startSession({ title: t('setupTitle', { name }), text: t('setupPrompt', { name, about }), agent: name });
  return { name, sessionId };
}

// ---------- http ----------
// CORS for the desktop app (its pages come from tauri://localhost) and HERMES_UI_CORS_ORIGINS. Only the
// Bearer token works across origins: no credentials (the device cookie is SameSite=Strict anyway).
const CORS_ORIGINS = new Set(['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost', ...cfg.corsOrigins]);
function cors(req, res) {
  const origin = req.headers.origin;
  if (!origin || !CORS_ORIGINS.has(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, accept');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '600');
  return true;
}
function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
const sameSecret = (given, secret) => {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(secret);
  return !!secret && a.length === b.length && crypto.timingSafeEqual(a, b);
};
const tokenOk = (given) => sameSecret(given, TOKEN);
const bearer = (req) => { const h = req.headers.authorization || ''; return h.startsWith('Bearer ') ? h.slice(7) : ''; };
// A request is local only when it reached us directly on loopback with a loopback Host header.
// Tunnels (cloudflared, tailscaled), reverse proxies and the iroh gateway also connect from loopback, but
// carry their public Host / forwarding headers.
function isLocal(req) {
  const host = String(req.headers.host || '').replace(/:\d+$/, '');
  const fwd = req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers['tailscale-user-login'] || req.headers['x-forwarded-host'] || req.headers['forwarded'] || req.headers['x-iroh-remote-id'] || req.headers['x-agentbox-user'] || req.headers['x-agentbox-via'];
  return !fwd && ['127.0.0.1', 'localhost', '[::1]'].includes(host);
}
function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((x) => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
}
// Bearer/query token (scripts, legacy) or the HttpOnly device cookie issued by /api/login or pairing.
// iroh: the gateway sets X-Iroh-Remote-Id from the QUIC handshake (clients cannot forge it through
// the gateway). It is trusted only on loopback connections, i.e. coming from our own gateway child.
const irohId = (req) => (cfg.remote === 'iroh' && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
  ? String(req.headers['x-iroh-remote-id'] || '') : '');
// Proxy mode (HERMES_UI_AUTH=proxy): a reverse proxy in front of us (agentbox's Caddy) authenticated the
// user. A request counts only with the shared secret (compared in constant time) and a non-empty user
// header; nothing else (token, device cookie, iroh id) is accepted then.
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();
const PROXY_SECRET_HASH = cfg.auth === 'proxy' ? sha256(cfg.proxySecret) : null;
function proxyUser(req) {
  const given = req.headers['x-agentbox-proxy-secret'];
  const user = String(req.headers['x-agentbox-user'] || '').trim();
  if (typeof given !== 'string' || !given || !user) return null;
  return crypto.timingSafeEqual(sha256(given), PROXY_SECRET_HASH) ? user.slice(0, 120) : null;
}
function authorized(req, url) {
  if (cfg.auth === 'proxy') {
    const user = proxyUser(req);
    if (!user) return null;
    // X-Agentbox-Via: how the request reached the proxy (browser session, a paired device over iroh, …).
    const via = String(req.headers['x-agentbox-via'] || '').trim().slice(0, 40);
    return { via: 'proxy', user, proxyVia: via || null };
  }
  const rid = irohId(req);
  if (rid) {
    // Over iroh only the paired device identity counts, never a cookie or token.
    const d = devices.verifyIroh(rid);
    return d ? { via: 'iroh', device: d } : null;
  }
  const h = req.headers.authorization || '';
  if (tokenOk(h.startsWith('Bearer ') ? h.slice(7) : url.searchParams.get('token'))) return { via: 'token' };
  const dev = devices.verify(cookies(req).hk_device);
  if (dev) return { via: 'device', device: dev };
  return null;
}
function deviceCookie(req, value, maxAgeS) {
  const secure = !isLocal(req) ? '; Secure' : '';
  return `hk_device=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeS}${secure}`;
}
// Brute-force brake for login/pairing: 10 failures per client per 10 minutes.
const failures = new Map();
function clientKey(req) { return String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress); }
function limited(req) {
  const f = failures.get(clientKey(req));
  return f && f.count >= 10 && Date.now() - f.since < 600000;
}
function fail(req) {
  const k = clientKey(req);
  const f = failures.get(k);
  if (!f || Date.now() - f.since > 600000) failures.set(k, { count: 1, since: Date.now() });
  else f.count++;
}
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 60 * 1024 * 1024) throw Object.assign(new Error('payload too large'), { status: 413 });
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}
const STATIC = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.map': 'application/json', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.icc': 'application/vnd.iccprofile' };
const SECURITY_HEADERS = { 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
const MEDIA = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.webm': 'audio/webm', '.mp4': 'audio/mp4', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };

// index.html with <base href> and the page config, and the JS bundles with the real base path
// (src/page.mjs), re-rendered when the build changes.
const builtCache = new Map();
function builtFile(rel) {
  const file = path.join(WEB_DIST, rel);
  const st = fs.statSync(file);
  const hit = builtCache.get(rel);
  if (hit?.mtimeMs === st.mtimeMs) return hit.body;
  const text = fs.readFileSync(file, 'utf8');
  const body = rel === 'index.html' ? renderIndex(text, cfg) : withBasePath(text, cfg.basePath);
  builtCache.set(rel, { mtimeMs: st.mtimeMs, body });
  return body;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let p = url.pathname;
  // Behind a proxy that strips HERMES_UI_BASE_PATH (Caddy handle_path) requests arrive without it;
  // direct requests (or a proxy that keeps the prefix) carry it, so it is stripped here as well.
  if (cfg.basePath) {
    if (p === cfg.basePath) {
      res.writeHead(308, { Location: `${cfg.basePath}/${url.search}` });
      return res.end();
    }
    if (p.startsWith(`${cfg.basePath}/`)) p = p.slice(cfg.basePath.length);
  }
  let m0;
  try {
    if (!p.startsWith('/api/')) {
      if (!cfg.ui) return send(res, 404, { error: 'headless: UI disabled (HERMES_UI_SERVE_UI=off)' });
      // The web build (app/dist-web); unknown paths fall back to index.html (client-side routes like /pair).
      let file = path.join(WEB_DIST, decodeURIComponent(p));
      if (!file.startsWith(WEB_DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        // A missing file of the build (an old bundle chunk after an update) is a 404, never index.html:
        // the service worker must not cache a page under a script's name.
        if (/^\/(_expo|assets|vendor)\//.test(p) || /\.(m?js|css|wasm|png|svg|woff2|json|webmanifest|map)$/.test(p)) return send(res, 404, { error: 'not found' });
        file = path.join(WEB_DIST, 'index.html');
      }
      if (!fs.existsSync(file)) return send(res, 503, { error: 'frontend not built – run npm run build' });
      const rel = path.relative(WEB_DIST, file).split(path.sep).join('/');
      // Content-hashed file names (bundles, Expo assets): cached for good; everything else revalidates.
      const immutable = rel.startsWith('_expo/static/') || rel.startsWith('assets/');
      const headers = { 'Content-Type': STATIC[path.extname(file)] || 'application/octet-stream', 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache', ...SECURITY_HEADERS };
      res.writeHead(200, headers);
      return needsBasePath(rel) ? res.end(builtFile(rel)) : fs.createReadStream(file).pipe(res);
    }

    if (cors(req, res) && req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    // ---- proxy mode: sign-in and pairing belong to the proxy; health answers on direct loopback ----
    if (cfg.auth === 'proxy') {
      if (p === '/api/health' && isLocal(req)) return send(res, 200, { ok: true, gateway: gateway.connected });
      if (p === '/api/login' || p === '/api/pair/redeem') return send(res, 403, { error: 'Sign-in and pairing are handled by the proxy (HERMES_UI_AUTH=proxy)' });
    }

    // ---- unauthenticated: login with the board token, or redeem a pairing code ----
    if (p === '/api/login' && req.method === 'POST') {
      if (limited(req)) return send(res, 429, { error: 'Zu viele Versuche, bitte 10 Minuten warten.' });
      const { token, name } = await readJson(req);
      if (!tokenOk(token)) { fail(req); return send(res, 401, { error: 'Token falsch' }); }
      const dev = devices.issue({ name: name || 'Browser', via: 'token', remote: !isLocal(req) });
      return send(res, 200, { ok: true }, { 'Set-Cookie': deviceCookie(req, dev.cookie, dev.maxAgeS) });
    }
    if (p === '/api/pair/redeem' && req.method === 'POST') {
      if (limited(req)) return send(res, 429, { error: 'Zu viele Versuche, bitte 10 Minuten warten.' });
      const { code, name } = await readJson(req);
      const rid = irohId(req);
      const dev = devices.redeem(code, { name: name || 'Device', remote: !isLocal(req), irohId: rid || null });
      if (!dev) { fail(req); return send(res, 401, { error: 'Pairing code invalid or expired' }); }
      syncIrohAccess();
      broadcast('devices', devices.list());
      return send(res, 200, { ok: true }, { 'Set-Cookie': deviceCookie(req, dev.cookie, dev.maxAgeS) });
    }

    // ---- notify: a message from a script or another Hermes profile, into the inbox ----
    // The board token works, and so does HERMES_UI_NOTIFY_TOKEN, which may call nothing else.
    // Proxy mode: scripts on the same machine call us directly on loopback with the notify token (there is
    // no board token); through the proxy only its own authentication counts.
    if (p === '/api/notify' && req.method === 'POST') {
      const notifyOk = sameSecret(bearer(req), cfg.notifyToken) && (cfg.auth !== 'proxy' || isLocal(req));
      const by = notifyOk ? 'notify-token' : authorized(req, url) ? cfg.auth : null;
      if (!by) return send(res, 401, { error: 'unauthorized' });
      const item = inbox.add(parseNotify(await readNotifyBody(req)));
      notifyAutomation(item);
      console.log(`notify: "${item.group}" (${item.level}) via ${by}`);
      return send(res, 201, { ok: true, id: item.id });
    }

    const auth = authorized(req, url);
    if (!auth) return send(res, 401, { error: 'unauthorized' });
    // Who did something, for logs and inbox entries: the paired device, the proxy's user or "token".
    const actor = auth.device?.name || auth.user || auth.via;

    // ---- plugins: catalog, settings, views and actions (src/plugins/host.mjs) ----
    if (p === '/api/plugins' || p.startsWith('/api/plugins/')) return plugins.http(req, res, { url, path: p, actor, send });

    if (p === '/api/logout' && req.method === 'POST') {
      if (auth.device) { devices.revoke(auth.device.id); push?.removeDevice(auth.device.id); }
      return send(res, 200, { ok: true }, { 'Set-Cookie': deviceCookie(req, '', 0) });
    }
    if (p === '/api/remote' && req.method === 'GET') {
      return send(res, 200, { remote: remoteView(), devices: cfg.auth === 'proxy' ? [] : devices.list(), local: isLocal(req), current: auth.device?.id || null });
    }
    if (cfg.auth === 'proxy' && (p === '/api/pair' || p.startsWith('/api/devices/'))) {
      return send(res, 403, { error: `Devices are paired by the proxy${cfg.pairingUrl ? ` (${cfg.pairingUrl})` : ''}` });
    }
    // Pairing codes are minted only from the Mac itself, so a leaked remote session cannot add devices.
    if (p === '/api/pair' && req.method === 'POST') {
      if (!isLocal(req)) return send(res, 403, { error: 'Pairing is only possible on the host machine' });
      let link, code, expiresAt;
      if (cfg.remote === 'iroh') {
        const st = remote.state;
        if (!st.endpointId) return send(res, 409, { error: 'iroh gateway is not online yet' });
        // The UI is a static PWA (any host, e.g. GitHub Pages); it learns where to connect from the fragment,
        // which never reaches a server.
        const ui = cfg.uiUrl || `http://127.0.0.1:${PORT}${cfg.basePath}`;
        ({ code, expiresAt } = devices.pairingCode());
        const frag = new URLSearchParams({ iroh: st.endpointId, ...(st.relayUrl ? { relay: st.relayUrl } : {}), pair: code });
        link = `${ui}/#${frag}`;
        syncIrohAccess();
        setTimeout(syncIrohAccess, 10 * 60 * 1000 + 1000);
      } else {
        const base = remote.state.url;
        if (!base) return send(res, 409, { error: 'Remote access is not online' });
        ({ code, expiresAt } = devices.pairingCode());
        link = `${base}/pair#${code}`;
      }
      const svg = await QRCode.toString(link, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
      return send(res, 200, { link, svg, expiresAt });
    }
    if ((m0 = p.match(/^\/api\/devices\/([^/]+)$/)) && req.method === 'DELETE') {
      devices.revoke(decodeURIComponent(m0[1]));
      push?.removeDevice(decodeURIComponent(m0[1]));
      syncIrohAccess();
      broadcast('devices', devices.list());
      return send(res, 200, { ok: true, devices: devices.list() });
    }

    // ---- inbox ----
    if (p === '/api/inbox' && req.method === 'GET') {
      const before = Number(url.searchParams.get('before')) || Infinity;
      return send(res, 200, { open: openItems(), items: inbox.list({ before, limit: 300 }), unread: inbox.unread(), paseo: { connected: paseo.connected, canRespond: paseo.canRespond } });
    }
    if (p === '/api/inbox/read' && req.method === 'POST') {
      const { ids } = await readJson(req);
      const changed = inbox.markRead(ids === 'all' ? 'all' : Array.isArray(ids) ? ids.map(String) : []);
      broadcast('inbox-read', { ids: ids === 'all' ? 'all' : changed });
      pushInbox();
      return send(res, 200, { ok: true, unread: inbox.unread() });
    }
    if ((m0 = p.match(/^\/api\/paseo\/agents\/([0-9a-f-]{36})\/permissions\/([^/]+)$/)) && req.method === 'POST') {
      const [, agentId, rid] = m0.map(decodeURIComponent);
      const { decision, message } = await readJson(req);
      if (!['allow', 'deny'].includes(decision)) return send(res, 400, { error: 'decision must be allow or deny' });
      const a = paseo.agents.get(agentId);
      if (!a || !(a.pendingPermissions || []).some((x) => x.id === rid)) return send(res, 409, { error: t('promptGone') });
      if (!inbox.has(`perm:${rid}`)) observeAgent(agentId);
      const who = actor;
      console.log(`paseo permission ${rid} of agent ${agentId}: ${decision} by ${who}`);
      const result = await paseo.respondPermission(agentId, rid, decision, decision === 'deny' ? String(message || '').slice(0, 500) || undefined : undefined);
      inbox.resolve(`perm:${rid}`, { by: 'ui', decision, device: who });
      pushInbox();
      return send(res, 200, { ok: true, result });
    }

    // ---- library (skills, MCP servers) ----
    if (await handleLibrary(library, { req, res, p, url, send, readJson, actor })) return;

    // ---- web push ----
    if (p.startsWith('/api/push')) {
      if (!push) return send(res, 404, { error: 'push disabled (HERMES_UI_PUSH=off)' });
      const deviceKey = auth.device?.id || (auth.user ? `proxy:${auth.user}` : auth.via);
      const deviceName = auth.device?.name || auth.user || 'Browser';
      if (p === '/api/push' && req.method === 'GET') return send(res, 200, { publicKey: push.publicKey, subscriptions: push.forDevice(deviceKey) });
      const body = await readJson(req);
      if (p === '/api/push/subscribe' && req.method === 'POST') return send(res, 200, push.subscribe(deviceKey, deviceName, body.subscription, body.settings));
      // Native app (app/): FCM device token instead of a Web Push subscription.
      if (p === '/api/push/native' && req.method === 'POST') {
        try { return send(res, 200, push.subscribeNative(deviceKey, deviceName, body, body.settings)); } catch (err) { return send(res, err.status || 400, { error: err.message }); }
      }
      if (p === '/api/push/settings' && req.method === 'POST') {
        const settings = push.updateSettings(deviceKey, body.endpoint, body.settings || {});
        return settings ? send(res, 200, { settings }) : send(res, 404, { error: 'subscription not found' });
      }
      if (p === '/api/push/unsubscribe' && req.method === 'POST') { push.unsubscribe(deviceKey, body.endpoint); return send(res, 200, { ok: true }); }
      if (p === '/api/push/test' && req.method === 'POST') {
        if (!push.forDevice(deviceKey).some((x) => x.endpoint === body.endpoint)) return send(res, 404, { error: 'subscription not found' });
        const sent = await push.notify({ category: 'done', source: 'hermes', title: 'Hermes UI', body: t('nTestBody'), tag: 'test', url: '#/inbox', badge: badgeCount(), ttl: 120 }, { only: body.endpoint });
        return send(res, sent ? 200 : 502, sent ? { ok: true } : { error: 'push service refused the message' });
      }
      if (p === '/api/push/presence' && req.method === 'POST') { push.setPresence(deviceKey, body.visible); return send(res, 200, { ok: true }); }
      return send(res, 404, { error: 'not found' });
    }

    if (p === '/api/events') {
      sse.attach(req, res, [
        ['gateway', { connected: gateway.connected }],
        ['remote', remoteView()],
        ['inbox', { open: openItems(), unread: inbox.unread() }],
      ]);
      return;
    }
    if (p === '/api/health') return send(res, 200, { ok: true, gateway: gateway.connected, origin: gateway.origin, bootId: sse.bootId, build: sse.build() });

    let m;
    if ((m = p.match(/^\/api\/media\/([^/]+)\/([^/]+)$/))) {
      const file = board.mediaPath(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
      if (!file || !fs.existsSync(file)) return send(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': MEDIA[path.extname(file)] || 'application/octet-stream' });
      return fs.createReadStream(file).pipe(res);
    }

    if (p === '/api/file' || p === '/api/hermes-file') {
      // Images referenced by local path in transcripts and MEDIA attachments; see src/local-files.mjs.
      const img = resolveImage(url.searchParams.get('path'));
      if (!img) return send(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': img.type, 'Content-Length': img.size, 'Cache-Control': 'private, max-age=3600', 'Content-Security-Policy': "default-src 'none'; sandbox", ...SECURITY_HEADERS });
      return fs.createReadStream(img.file).pipe(res);
    }

    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/file(\/text)?$/)) && (req.method === 'GET' || req.method === 'HEAD')) {
      // A file the chat mentions: preview (inline types only), text (JSON) or download. Everything else 404.
      const id = decodeURIComponent(m[1]);
      const key = url.searchParams.get('path') || '';
      const refs = sessionRefs(id);
      const f = refs?.has(key) ? files.resolve(key, { explicit: refs.get(key) }) : null;
      if (!f) return send(res, 404, { error: 'not found' });
      const { maxPreviewBytes, maxDownloadBytes } = files.limits;
      if (m[2]) {
        if (!files.previewable(f) || inlineType(f.file)) return send(res, 415, { error: 'no text preview for this file' });
        return send(res, 200, files.readText(f));
      }
      const safe = { 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (url.searchParams.get('download') === '1') {
        if (f.size > maxDownloadBytes) return send(res, 413, { error: `larger than ${cfg.files.maxDownloadMb} MB (HERMES_UI_FILE_DOWNLOAD_MB)` });
        return sendFile(req, res, { file: f.file, type: 'application/octet-stream', size: f.size, mtimeMs: f.mtimeMs }, { ...safe, 'Content-Disposition': attachmentHeader(f.name), 'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Frame-Options': 'DENY' });
      }
      // Inline: images (no SVG), audio, video, PDF. HTML, SVG and the rest are never rendered from here.
      const type = inlineType(f.file);
      if (!type || !files.previewable(f)) return send(res, 415, { error: 'not previewable' });
      if (f.size > (type.startsWith('video/') ? maxDownloadBytes : maxPreviewBytes)) return send(res, 413, { error: 'too large for a preview' });
      const csp = /^(audio|video)\//.test(type) ? "default-src 'none'; media-src 'self'" : type === 'application/pdf' ? "default-src 'none'; object-src 'self'" : "default-src 'none'; sandbox";
      return sendFile(req, res, { file: f.file, type, size: f.size, mtimeMs: f.mtimeMs }, { ...safe, 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'Content-Security-Policy': csp });
    }

    if (p === '/api/search' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').slice(0, 200);
      const { title, content } = store.search(q, { includeArchived: url.searchParams.get('archived') === '1', limit: 30 });
      const card = (id) => {
        const row = store.getSession(id);
        return row && !isEmptyShell(row) ? { ...toCard(row), archived: !!row.archived, messageCount: row.message_count || 0 } : null;
      };
      const byTitle = title.map((id) => { const c = card(id); return c && { session: c }; }).filter(Boolean);
      const titled = new Set(title);
      const byContent = content.map((h) => {
        const c = card(h.id);
        const role = h.role === 'user' && previewOf(h.head, { kind: h.kind }).event ? 'event' : h.role;
        return c && { session: c, hit: { msgId: h.msg_id, role, ts: h.ts, snippet: h.snip, hits: h.hits }, alsoTitle: titled.has(h.id) };
      }).filter(Boolean);
      return send(res, 200, { q, title: byTitle, content: byContent });
    }
    if (p === '/api/sessions' && req.method === 'GET') {
      const pinnedIds = [...new Set([...Object.keys(board.data.created), ...Object.keys(board.data.overrides)])];
      const drafts = Object.values(board.data.drafts).map(draftCard);
      let page;
      // Chat-tab sessions are never board cards (ADR 0022): left out in SQL, before the LIMIT.
      // The chip bars (ADR 0024, 0025): labels and agents, OR within a bar, AND between them.
      const set = (k) => (url.searchParams.get(k) ? new Set(url.searchParams.get(k).split(',')) : null);
      const [wantLabels, wantAgents] = [set('labels'), set('agents')];
      const keep = (c) => (!wantLabels || wantLabels.has(c.label)) && (!wantAgents || wantAgents.has(c.agent));
      const filter = (wantLabels || wantAgents) && { keep, ids: store.labelRows().filter((r) => keep({ label: labels.labelOf(r), agent: r.agent })).map((r) => r.id) };
      try { page = sessionPage(url.searchParams, { store, systemSources: SYSTEM_SOURCES, pinnedIds, excludeIds: quick.ids(), drafts, toCard, isEmptyShell, filter }); }
      catch (err) { if (err.status === 400) return send(res, 400, { error: err.message }); throw err; }
      return send(res, 200, { ...page, gateway: gateway.connected });
    }

    // ---- Chat tab: the feed of one-message sessions (ADR 0022) ----
    if (p === '/api/quick' && req.method === 'GET') {
      const raw = Number(url.searchParams.get('limit'));
      const limit = raw > 0 ? Math.min(Math.floor(raw), 200) : 50;
      const before = url.searchParams.get('before');
      if (before && !parseFeedCursor(before)) return send(res, 400, { error: 'invalid cursor' });
      return send(res, 200, { ...quickFeed({ limit, before }), profile: profileView(), gateway: gateway.connected });
    }
    if (p === '/api/quick' && req.method === 'POST') {
      const body = await readJson(req);
      if (!String(body.text || '').trim() && !body.images?.length && !body.audio) return send(res, 400, { error: 'empty message' });
      const id = await startQuick(body);
      const card = cardById(id);
      if (!card) return send(res, 502, { error: 'Hermes did not create the session' });
      const item = quickItem(card);
      broadcast('quick', item);
      return send(res, 200, { item });
    }

    // The "new chat" model picker: Hermes' model.options for this backend's profile (models.mjs).
    if (p === '/api/models' && req.method === 'GET') {
      if (!gateway.connected) return send(res, 503, { error: 'Hermes gateway not connected' });
      try { return send(res, 200, await modelOptionsCached()); } catch (err) { return send(res, 502, { error: err.message }); }
    }

    // ---- projects (Hermes profiles) and labels (Hermes projects), ADR 0024 ----
    if (p === '/api/profiles' && req.method === 'GET') return send(res, 200, await profileList());
    if (p === '/api/profiles' && req.method === 'POST') {
      const body = await readJson(req);
      return send(res, 200, await createProfile({ name: body.name, description: body.description, avatar: body.avatar || null, setup: !!body.setup, ...(body.bereich ? { bereich: String(body.bereich) } : {}) }));
    }
    if (p === '/api/profiles/active' && req.method === 'POST') {
      const { name } = await readJson(req);
      needGateway();
      await activateProfile(checkProfileName(name));
      return send(res, 200, { active: activeProfile.name });
    }
    if ((m = p.match(/^\/api\/profiles\/([^/]+)(\/avatar)?$/))) {
      const name = checkProfileName(decodeURIComponent(m[1]));
      if (!m[2] && req.method === 'GET') {
        needGateway();
        const d = await gateway.call('profiles.describe', { name }, 15000);
        return send(res, 200, { name, description: d?.description || '', soul: d?.soul || '', model: d?.model || { provider: '', default: '' } });
      }
      if (!m[2] && req.method === 'PATCH') {
        needGateway();
        const body = await readJson(req);
        const patch = { name };
        if (typeof body.description === 'string') patch.description = body.description.slice(0, 500);
        if (typeof body.soul === 'string') patch.soul = body.soul.slice(0, 200000);
        if (typeof body.bereich === 'string') await assignBereich(name, body.bereich);
        const r = Object.keys(patch).length > 1 ? await gateway.call('profiles.configure', patch, 30000) : { ok: true, applied: {} };
        broadcast('profiles', {});
        return send(res, 200, { ok: !!r?.ok, applied: r?.applied || {} });
      }
      if (m[2] && req.method === 'GET') {
        needGateway();
        const a = await gateway.call('profiles.get_asset', { name, asset: 'avatar' }, 15000);
        const img = a?.found && decodeDataUrl(a.data);
        if (!img) return send(res, 404, { error: 'no avatar' });
        res.writeHead(200, { 'Content-Type': img.mime, 'Content-Length': img.bytes.length, 'Cache-Control': 'private, max-age=60' });
        return res.end(img.bytes);
      }
      if (m[2] && req.method === 'PUT') {
        needGateway();
        const body = await readJson(req);
        await gateway.call('profiles.set_asset', body.clear ? { name, asset: 'avatar', clear: true } : { name, asset: 'avatar', data: String(body.data || '') }, 30000);
        broadcast('profiles', {});
        return send(res, 200, { ok: true });
      }
    }
    if (p === '/api/labels' && req.method === 'GET') {
      if (!labels.supported && gateway.connected) await labels.refresh();
      const counts = url.searchParams.get('counts') === '1' ? labels.counts(store.labelRows()) : undefined;
      if (counts) for (const d of Object.values(board.data.drafts)) counts[d.label || DEFAULT_LABEL] = (counts[d.label || DEFAULT_LABEL] || 0) + 1;
      return send(res, 200, { ...labelList(), ...(counts ? { counts } : {}) });
    }
    if (p === '/api/labels' && req.method === 'POST') {
      needGateway();
      const body = await readJson(req);
      return send(res, 200, { label: await labels.create({ name: body.name, color: body.color, folder: body.folder || null }) });
    }
    if ((m = p.match(/^\/api\/labels\/([^/]+)$/)) && (req.method === 'PATCH' || req.method === 'DELETE')) {
      needGateway();
      const id = decodeURIComponent(m[1]);
      if (req.method === 'DELETE') {
        await labels.remove(id);
        // Drafts of a deleted label start with Default; started chats follow Hermes (their folder stays).
        for (const d of Object.values(board.data.drafts)) if (d.label === id) d.label = DEFAULT_LABEL;
        board.save();
        return send(res, 200, { ok: true });
      }
      const body = await readJson(req);
      return send(res, 200, { label: await labels.update(id, { name: body.name, color: body.color }) });
    }

    // ---- Bereiche and their agents (ADR 0025) ----
    if (p === '/api/bereiche' && req.method === 'GET') {
      await loadProfileRows();
      return send(res, 200, { active: bereich.id, bereiche: bereichList() });
    }
    if (p === '/api/bereiche' && req.method === 'POST') return send(res, 200, { bereich: await createBereich(await readJson(req)) });
    if (p === '/api/bereiche/active' && req.method === 'POST') {
      needGateway();
      await activateBereich(String((await readJson(req)).id || ''));
      return send(res, 200, { active: bereich.id });
    }
    if ((m = p.match(/^\/api\/bereiche\/([^/]+)$/)) && (req.method === 'PATCH' || req.method === 'DELETE')) {
      needGateway();
      const id = decodeURIComponent(m[1]);
      if (req.method === 'DELETE') await deleteBereich(id);
      else await updateBereich(id, await readJson(req));
      return send(res, 200, { ok: true });
    }
    if (p === '/api/usage' && req.method === 'GET') {
      return send(res, 200, await usage.report({ fresh: url.searchParams.get('fresh') === '1' }));
    }
    if (p === '/api/agents' && req.method === 'GET') {
      return send(res, 200, {
        bereich: { id: bereich.id, name: bereich.name },
        lead: store.lead,
        agents: bereich.agents.map((name) => ({ name, connected: !!gateway.of(name)?.connected, botChat: store.botChat(name), lead: name === store.lead })),
      });
    }
    if ((m = p.match(/^\/api\/agents\/([^/]+)\/(bot-chat|routines)(?:\/([^/]+))?$/))) {
      const agent = decodeURIComponent(m[1]);
      if (!bereich.agents.includes(agent)) return send(res, 404, { error: 'agent not in this Bereich' });
      // The chat titled "Bot Chat" (where other agents reach this one with message_agent), made on first use.
      if (m[2] === 'bot-chat' && req.method === 'POST') {
        let id = store.botChat(agent);
        if (!id) {
          await agentReady(agent);
          id = (await gateway.createSession({ title: 'Bot Chat', agent })).id;
          board.data.created[id] = Date.now();
          board.save();
          pushCard(id, true);
        }
        return send(res, 200, { id });
      }
      // Routines: the agent's Hermes cron jobs (cron.manage on its own connection).
      if (m[2] === 'routines') {
        await agentReady(agent, 3000);
        const cron = (params) => gateway.callAs(agent, 'cron.manage', params, 30000).catch((err) => {
          throw Object.assign(err, { status: unsupported(err) ? 501 : (err.status || 400) });
        });
        if (!m[3] && req.method === 'GET') {
          const r = await cron({ action: 'list', include_disabled: true });
          return send(res, 200, { jobs: r?.jobs || [] });
        }
        if (!m[3] && req.method === 'POST') {
          const b = await readJson(req);
          if (!String(b.schedule || '').trim() || !String(b.prompt || '').trim()) return send(res, 400, { error: 'schedule and prompt required' });
          const r = await cron({ action: 'add', name: String(b.name || '').trim(), schedule: String(b.schedule).trim(), prompt: String(b.prompt), deliver: b.botChat ? 'bot-chat' : undefined });
          if (r?.success === false) return send(res, 400, { error: r.error || 'refused' });
          return send(res, 200, r || {});
        }
        if (m[3] && req.method === 'POST') {
          const action = String((await readJson(req)).action || '');
          if (!['pause', 'resume'].includes(action)) return send(res, 400, { error: 'action is pause or resume' });
          return send(res, 200, await cron({ action, name: decodeURIComponent(m[3]) }) || {});
        }
        if (m[3] && req.method === 'DELETE') return send(res, 200, await cron({ action: 'remove', name: decodeURIComponent(m[3]) }) || {});
      }
    }

    // ---- Group chats (Hermes hosted rooms, groups.*): rooms whose members are all agents of the Bereich ----
    if (p === '/api/groups' && req.method === 'GET') {
      if (!gateway.connected) return send(res, 200, { supported: false, rooms: [] });
      try {
        const r = await gateway.call('groups.list', { limit: 100, offset: 0 }, 15000);
        const mine = (room) => (room.members || []).every((mb) => bereich.agents.includes(mb.profile));
        return send(res, 200, { supported: true, rooms: (r?.rooms || []).filter((room) => !room.disbanded_at && mine(room)) });
      } catch (err) {
        if (unsupported(err)) return send(res, 200, { supported: false, rooms: [] });
        throw err;
      }
    }
    if (p === '/api/groups' && req.method === 'POST') {
      needGateway();
      const b = await readJson(req);
      const members = [...new Set(b.members || [])];
      if (!members.every((a) => bereich.agents.includes(a))) return send(res, 400, { error: 'members must be agents of this Bereich' });
      if (members.length < 2 || members.length > 6) return send(res, 400, { error: 'a group chat has 2 to 6 agents' });
      const name = String(b.name || '').trim() || members.join(', ');
      const roster = members.map((a) => ({ member_id: a, profile: a, handle: a, target: { kind: 'local', profile: a }, display_name: profileEntry(profileRows.find((r) => r.name === a) || { name: a }, '').label }));
      const r = await gateway.call('groups.create', { room_id: `room-${crypto.randomUUID()}`, name, members: roster }, 30000)
        .catch((err) => { throw Object.assign(err, { status: 400 }); });
      broadcast('groups', {});
      return send(res, 200, { room: r?.room });
    }
    if ((m = p.match(/^\/api\/groups\/([^/]+)(?:\/(messages|stop))?$/))) {
      needGateway();
      const room = decodeURIComponent(m[1]);
      const call = (method, params) => gateway.call(method, { room_id: room, ...params }, 30000).catch((err) => { throw Object.assign(err, { status: err.status || 400 }); });
      if (!m[2] && req.method === 'GET') {
        const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
        return send(res, 200, await call('groups.log', { since_seq: since, limit: 200 }));
      }
      if (m[2] === 'messages' && req.method === 'POST') {
        const text = String((await readJson(req)).text || '').trim();
        if (!text) return send(res, 400, { error: 'text required' });
        const eventId = crypto.randomUUID();
        return send(res, 200, await call('groups.send', { event_id: eventId, payload: { text, thread_id: eventId } }));
      }
      if (m[2] === 'stop' && req.method === 'POST') return send(res, 200, await call('groups.stop', {}));
      if (!m[2] && req.method === 'PATCH') {
        const name = String((await readJson(req)).name || '').trim();
        if (!name) return send(res, 400, { error: 'name required' });
        await call('groups.rename', { event_id: crypto.randomUUID(), name });
        broadcast('groups', {});
        return send(res, 200, { ok: true });
      }
      if (!m[2] && req.method === 'DELETE') {
        await call('groups.disband', {});
        broadcast('groups', {});
        return send(res, 200, { ok: true });
      }
    }

    if (p === '/api/sessions' && req.method === 'POST') {
      const body = await readJson(req);
      if (body.draft) return send(res, 200, { session: createDraft({ title: body.title || '', text: body.text || '', test: !!body.test, images: body.images || [], audio: body.audio || null, ...modelChoice(body), label: body.label, agent: body.agent }) });
      const id = await startSession(body);
      return send(res, 200, { session: cardById(id) });
    }

    if ((m = p.match(/^\/api\/sessions\/([^/]+)$/)) && req.method === 'GET') {
      const id = decodeURIComponent(m[1]);
      if (id.startsWith('draft:')) {
        const d = board.data.drafts[id];
        if (!d) return send(res, 404, { error: 'not found' });
        const attachments = [...d.images.map((i) => ({ kind: 'image', url: i.url })), ...(d.audio ? [{ kind: 'audio', url: d.audio.url }] : [])];
        return send(res, 200, { session: draftCard(d), messages: [{ role: 'user', text: d.text, ts: d.createdAt, attachments }] });
      }
      const card = cardById(id);
      if (!card) return send(res, 404, { error: 'not found' });
      // Follow the session live on our gateway socket (history comes from state.db).
      openFollow = id;
      follow(id);
      reconcileOutbox(id); // a message that just landed in the transcript must not show twice
      // Latest window + hasMore; ?around=<message id> (a search hit) widens it back to that message.
      const around = url.searchParams.get('around');
      if (around != null && !(Number.isInteger(Number(around)) && Number(around) > 0)) return send(res, 400, { error: 'around must be a message id' });
      return send(res, 200, { session: card, ...threadMessagesPage(id, { aroundId: around == null ? undefined : Number(around) }) });
    }

    // Older messages, paged backwards from `before` (a message id already on the client). The newest
    // window comes from GET /api/sessions/:id above; this is only for scrolling further back.
    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/messages$/)) && req.method === 'GET') {
      const id = decodeURIComponent(m[1]);
      if (id.startsWith('draft:')) return send(res, 200, { messages: [], hasMore: false });
      if (!cardById(id)) return send(res, 404, { error: 'not found' });
      const before = Number(url.searchParams.get('before'));
      if (!Number.isInteger(before) || before < 1) return send(res, 400, { error: 'before must be a message id' });
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit == null ? THREAD_PAGE_SIZE : Number(rawLimit);
      if (!Number.isInteger(limit)) return send(res, 400, { error: 'limit must be an integer' });
      return send(res, 200, threadMessagesPage(id, { beforeId: before, limit: Math.min(Math.max(limit, 1), 200) }));
    }

    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/messages$/)) && req.method === 'POST') {
      const id = decodeURIComponent(m[1]);
      const body = await readJson(req);
      if (id.startsWith('draft:')) {
        const d = board.data.drafts[id];
        if (body.text) d.text = [d.text, body.text].filter(Boolean).join('\n\n');
        const newId = await startDraft(id);
        return send(res, 200, { session: cardById(newId) });
      }
      let sent;
      try {
        sent = await sendPrompt(id, body);
      } catch (err) {
        // The message stays in the thread as failed, with "send again".
        return send(res, 502, { error: err.message, session: cardById(id), ...threadMessagesPage(id) });
      }
      // voice: { transcribed, ms, error? } – a failed transcription is sent as an audio file and reported here.
      return send(res, 200, { session: cardById(id), ...threadMessagesPage(id), voice: sent.voice });
    }

    if ((m = p.match(/^\/api\/outbox\/([0-9a-f-]{36})(\/retry)?$/)) && (req.method === 'DELETE' || (m[2] && req.method === 'POST'))) {
      const e = outbox.get(m[1]);
      if (!e) return send(res, 404, { error: 'not found' });
      outbox.remove(e.id);
      if (m[2]) {
        // Images go again from the board's own copy (data/media); the text is what was sent before.
        const images = (e.attachments || []).filter((x) => x.kind === 'image').map((x) => {
          const file = board.mediaPath(...x.url.split('/').slice(-2).map(decodeURIComponent));
          return file && fs.existsSync(file) ? { name: path.basename(file), type: MEDIA[path.extname(file)] || 'image/png', data: fs.readFileSync(file).toString('base64') } : null;
        }).filter(Boolean);
        const text = images.length && e.text === t('seeAttachment') ? '' : e.text;
        try { await sendPrompt(e.sessionId, { text, images }); } catch (err) {
          return send(res, 502, { error: err.message, session: cardById(e.sessionId), ...threadMessagesPage(e.sessionId) });
        }
      }
      broadcast('reload', { id: e.sessionId, final: false });
      return send(res, 200, { session: cardById(e.sessionId), ...threadMessagesPage(e.sessionId) });
    }

    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/column$/)) && req.method === 'POST') {
      const id = decodeURIComponent(m[1]);
      const { column } = await readJson(req);
      if (!['auto', 'new', 'doing', 'waiting', 'done'].includes(column)) return send(res, 400, { error: 'bad column' });
      if (id.startsWith('draft:')) {
        if (column === 'doing') {
          const newId = await startDraft(id);
          return send(res, 200, { session: cardById(newId), replaced: id });
        }
        if (column === 'done') {
          delete board.data.drafts[id];
          board.save();
          broadcast('removed', { id });
          return send(res, 200, { session: null, removed: id });
        }
        return send(res, 200, { session: cardById(id) });
      }
      const row = store.getSession(id);
      if (!row) return send(res, 404, { error: 'not found' });
      if (quick.has(id)) return send(res, 409, { error: 'a Chat-tab session has no board column' });
      if (column === 'auto') delete board.data.overrides[id];
      else board.data.overrides[id] = { column, msgId: row.last_msg_id ?? 0, userMsgId: row.last_user_id ?? 0, at: Date.now() };
      board.save();
      const card = toCard(row);
      emitCard(card);
      return send(res, 200, { session: card });
    }

    // ---- Agents: Paseo (read-only) and Hermes' own children (read-only) ----
    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/paseo$/)) && req.method === 'GET') {
      const id = decodeURIComponent(m[1]);
      const list = paseoFor(id);
      await Promise.all(list.filter((a) => !a.known).map((a) => paseo.ensure(a.id)));
      return send(res, 200, { connected: paseo.connected, source: paseo.sourceLabel, agents: agentsFor(id) });
    }
    // Manual links (board.json attached / detached): an agent started outside any chat, or one linked wrongly.
    if (p === '/api/paseo/agents' && req.method === 'GET') {
      const list = [...paseo.agents.keys()].map((id) => paseo.view(id)).filter((a) => a.known && !a.archived)
        .sort((a, b) => Number(isBusyState(b.state)) - Number(isBusyState(a.state)) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      return send(res, 200, { connected: paseo.connected, agents: list.map(({ id, title, state, status, account, kind, cwd, updatedAt, createdAt }) => ({ id, title, state, status, account, kind, cwd, updatedAt, createdAt })) });
    }
    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/agents(?:\/([0-9a-f-]{36}))?$/)) && (req.method === 'POST' || (m[2] && req.method === 'DELETE'))) {
      const id = rootOf(decodeURIComponent(m[1]));
      if (!store.getSession(id)) return send(res, 404, { error: 'not found' });
      const agentId = req.method === 'POST' ? String((await readJson(req)).agentId || '').toLowerCase() : m[2];
      if (!FULL_ID.test(agentId)) return send(res, 400, { error: 'agentId must be a full agent id' });
      const attached = (board.data.attached[id] ||= {});
      const detached = (board.data.detached[id] ||= {});
      if (req.method === 'POST') { attached[agentId] = { at: Date.now() }; delete detached[agentId]; paseo.ensure(agentId); }
      else { delete attached[agentId]; detached[agentId] = { at: Date.now() }; }
      if (!Object.keys(attached).length) delete board.data.attached[id];
      if (!Object.keys(detached).length) delete board.data.detached[id];
      board.save();
      linksDirty = true;
      console.log(`agent ${agentId} ${req.method === 'POST' ? 'attached to' : 'detached from'} ${id} by ${actor}`);
      const card = cardById(id);
      if (card) { observeCard(card); emitCard(card); }
      return send(res, 200, { session: card, agents: agentsFor(id) });
    }
    if ((m = p.match(/^\/api\/agents\/(hermes(?::|%3A)[^/]+)\/timeline$/i)) && req.method === 'GET') {
      const id = decodeURIComponent(m[1]);
      const limit = Math.min(Number(url.searchParams.get('limit') || 150), 400);
      const parent = hermesAgents.index.get(id)?.parent;
      const agent = parent ? hermesAgents.agentsFor(parent).find((a) => a.id === id) : null;
      const t = hermesAgents.timeline(id, limit);
      if (!t) return send(res, 404, { error: 'not found' });
      return send(res, 200, { agent: agent || { id, provider: 'hermes', known: false, title: null, state: 'unknown', status: 'unknown' }, ...t });
    }
    if ((m = p.match(/^\/api\/paseo\/agents\/([0-9a-f-]{36})\/timeline$/)) && req.method === 'GET') {
      const id = m[1];
      await paseo.ensure(id);
      const limit = Math.min(Number(url.searchParams.get('limit') || 150), 400);
      return send(res, 200, await paseo.timeline(id, limit));
    }

    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/respond$/)) && req.method === 'POST') {
      const id = decodeURIComponent(m[1]);
      const { promptId, choice, answer, answers } = await readJson(req);
      const lv = getLive(id);
      const pr = lv.prompts.get(promptId);
      if (!pr) return send(res, 409, { error: t('promptGone') });
      const generation = pr.execution_generation ?? lv.generation;
      let result;
      if (pr.kind === 'approval') {
        if (!(pr.choices || []).includes(choice)) return send(res, 400, { error: t('invalidChoice', { choice }) });
        result = await gateway.respondApproval(id, { generation, promptId, choice });
      } else {
        // Multi-select answers go over the wire as a JSON array string, like the desktop app sends them.
        const text = Array.isArray(answers) ? JSON.stringify(answers) : String(answer ?? '');
        result = await gateway.respondClarify(id, { generation, promptId, answer: text });
      }
      lv.prompts.delete(promptId);
      lv.running = true;
      lv.activity = pr.kind === 'approval' ? (choice === 'deny' ? t('denied') : t('approved')) : t('answered');
      lv.at = Date.now();
      recordRequest(id, pr); // in case it was never recorded (e.g. answered right after a restart)
      inbox.resolve(`req:${promptId}`, { by: 'ui', device: actor, ...(pr.kind === 'approval' ? { choice } : { answer: clip(Array.isArray(answers) ? answers.join(', ') : answer ?? '', 200) }) });
      console.log(`hermes ${pr.kind} ${promptId} in ${id}: ${pr.kind === 'approval' ? choice : 'answered'} by ${actor}`);
      pushCard(id, true);
      pushInbox();
      return send(res, 200, { ok: true, result, session: cardById(id) });
    }

    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/interrupt$/)) && req.method === 'POST') {
      const id = decodeURIComponent(m[1]);
      const lv = getLive(id);
      await gateway.interrupt(id, lv.generation);
      return send(res, 200, { ok: true });
    }

    return send(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(req.method, p, err);
    return send(res, err.status || 500, { error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  const where = `http://${HOST.includes(':') ? `[${HOST}]` : HOST}:${PORT}${cfg.basePath}`;
  const authInfo = cfg.auth === 'proxy' ? 'auth: proxy (X-Agentbox-User + X-Agentbox-Proxy-Secret)' : `token: HERMES_UI_TOKEN in ${cfg.envFile}`;
  console.log(`Hermes UI API on ${where}/api${cfg.ui ? ` · UI on ${where}/` : ' (headless)'} · ${authInfo}`);
  gateway.connect();
  syncIrohAccess();
  remote.start();
  hermesAgents.scan();
  if (library) { library.on('change', (d) => broadcast('library', d)); library.start(); }
  plugins.startAll().catch((err) => console.error('plugins', err));
  if (PASEO_ON) {
    scanPaseoRefs();
    paseo.connect();
  }
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { remote.stop(); process.exit(0); });
