// The Chat tab (ADR 0022): short questions without a board card. Every message there starts its own
// Hermes session, marked here when it is created, before its first turn. The board leaves marked
// sessions out (GET /api/sessions, SSE `session`), the feed shows only them (GET /api/quick, SSE `quick`).
// Lives in data/quick-chat.json, next to board.json; Hermes' state.db stays read-only.

import fs from 'node:fs';
import path from 'node:path';

export class QuickChats {
  constructor(dir) {
    this.file = path.join(dir, 'quick-chat.json');
    fs.mkdirSync(dir, { recursive: true });
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      this.data = {};
    }
    this.data.sessions ||= {}; // sessionId -> { createdAt, text }: text = what was sent, until the transcript has it
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  has(id) { return !!id && Object.hasOwn(this.data.sessions, id); }
  get(id) { return this.has(id) ? this.data.sessions[id] : null; }
  ids() { return Object.keys(this.data.sessions); }

  add(id, { text = '', createdAt = Date.now() / 1000 } = {}) {
    this.data.sessions[id] = { createdAt, text };
    this.save();
  }

  remove(id) {
    if (!this.has(id)) return;
    delete this.data.sessions[id];
    this.save();
  }

  /**
   * One page of the feed, newest first (the app shows it bottom up, like a chat). Keyset cursor
   * "<createdAt>:<id>" over this file's own order, so the page never depends on Hermes' activity times.
   * @returns {{ ids: string[], nextCursor: string|null }}
   */
  page({ limit = 50, before = null } = {}) {
    const all = Object.entries(this.data.sessions)
      .map(([id, v]) => ({ id, at: v.createdAt || 0 }))
      .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
    const cut = parseFeedCursor(before);
    const rest = cut ? all.filter((x) => x.at < cut.ts || (x.at === cut.ts && x.id < cut.id)) : all;
    const ids = rest.slice(0, limit);
    return { ids: ids.map((x) => x.id), nextCursor: rest.length > limit ? `${ids.at(-1).at}:${ids.at(-1).id}` : null };
  }
}

export function parseFeedCursor(raw) {
  if (!raw) return null;
  const i = raw.indexOf(':');
  const ts = Number(raw.slice(0, i));
  const id = raw.slice(i + 1);
  return i > 0 && Number.isFinite(ts) && id ? { ts, id } : null;
}

/**
 * The thread line under a message, from the chat's transcript as the thread shows it
 * (server.mjs threadMessages): the first user message is the message itself, every later user or
 * assistant message a reply. Tools, Paseo items and events are not replies.
 * @param {{ role: string, text?: string, ts?: number, attachments?: unknown[] }[]} messages
 */
export function threadSummary(messages) {
  const first = messages.findIndex((m) => m.role === 'user');
  const isReply = (m) => (m.role === 'user' || m.role === 'assistant') && (String(m.text || '').trim() !== '' || m.attachments?.length > 0);
  const replies = first < 0 ? [] : messages.slice(first + 1).filter(isReply);
  const who = [];
  for (let i = replies.length - 1; i >= 0 && who.length < 2; i--) {
    const w = replies[i].role === 'assistant' ? 'hermes' : 'user';
    if (!who.includes(w)) who.push(w);
  }
  const last = replies.at(-1);
  return {
    message: first < 0 ? null : messages[first],
    replies: replies.length,
    lastReplyAt: last?.ts ?? null,
    participants: who,
  };
}

/** The Hermes profile this backend runs in (HERMES_HOME): "default", or the name under profiles/. */
export function profileOf(hermesHome) {
  const home = path.resolve(hermesHome);
  return path.basename(path.dirname(home)) === 'profiles' ? path.basename(home) : 'default';
}
