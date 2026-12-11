// The Mails plugin's mailbox connectors, one interface for both:
//   hermes  the companion Hermes plugin hermes-ui-mail (ctx.hermes.rpc → an MCP mail server Hermes allows)
//   google  the plugin's own Gmail connection (gmail.mjs: REST API, OAuth through the host, ADR 0024)
// AI work (analyze, classify_labels) always goes to the companion; with "google" no mailbox call does.
import { createGmail, GmailError, buildRaw, fullThread, replyHeaders, summary, replySubject } from './gmail.mjs';

export const COMPANION = 'hermes-ui-mail';
// Per sync: threads the list no longer returns whose state in the mailbox is checked.
export const STATE_PER_SYNC = 20;
// Labels of the mailbox are read again after this long (google; the companion's list once per sync).
const LABELS_TTL_S = 600;
const FULL_EVERY_S = 6 * 3600;

export class MailError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

/** A companion call; `{ok: false, error}` answers and RPC failures become MailErrors with a kind. */
export async function rpc(ctx, method, params, timeoutMs = 120_000) {
  if (!ctx.hermes.connected()) throw new MailError('offline', 'Hermes gateway not connected');
  let r;
  try {
    r = await ctx.hermes.rpc(COMPANION, method, params, { timeoutMs });
  } catch (err) {
    const msg = String(err?.message || err);
    if (/unknown method|method not found|-32601|not available on this|no such method|not loaded/i.test(msg)) throw new MailError('companion_missing', msg);
    if (/not connected|connection closed/i.test(msg)) throw new MailError('offline', msg);
    throw new MailError('rpc_error', msg);
  }
  if (r && r.ok === false) throw new MailError(r.error?.kind || 'error', r.error?.message || 'error');
  return r || {};
}

export const isGoogle = (s) => s.connector === 'google';
export const adapterOf = (s) => ({ preset: s.adapter || 'auto', ...(s.adapter === 'custom' ? { mapping: s.mapping || '{}' } : {}) });

/** Gmail and OAuth failures as MailErrors: not connected / reconnect → setup, the rest an error. */
function gmailFail(err) {
  if (err instanceof MailError) return err;
  if (err?.code === 'reconnect') return new MailError('not_connected', err.message);
  if (err instanceof GmailError || err?.name === 'GmailError') {
    if (err.status === 403 && /insufficient|scope|PERMISSION_DENIED/i.test(`${err.reason} ${err.message}`)) return new MailError('scope', err.message);
    if (err.status === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used/i.test(`${err.reason} ${err.message}`)) return new MailError('api_disabled', err.message);
    return new MailError('gmail_error', err.message);
  }
  return new MailError(err?.status === 504 || err?.status === 502 ? 'network' : 'gmail_error', String(err?.message || err));
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (err) { throw gmailFail(err); } };

/**
 * The mailbox of the current settings. Every method answers in the companion's shapes:
 *   caps            { send, preset, archive, unarchive, labels, unlabel, create_label }
 *   getThread(t)    { id, subject, participants, messages: [{ id, from, to, cc, date, subject, text }] }
 *   threadState(todo) { [id]: { known, exists, in_inbox, labels } }
 *   listLabels()    [{ id, name, system }]
 *   label(t, names, create) → [{ id, name }] set; unlabel(t, names); archive(t); unarchive(t)
 *   createDraft(t, draft) → { id }; send(t, draft) → { id }
 * `st` is the plugin's state (label names → ids).
 */
export function connector(ctx, s, st) {
  return isGoogle(s) ? google(ctx, s, st) : hermes(ctx, s);
}

function hermes(ctx, s) {
  const base = () => ({ server: s.server.trim(), adapter: adapterOf(s) });
  const ref = (t) => ({ thread_id: t.id, ...(t.messageIds ? { message_ids: t.messageIds } : {}) });
  return {
    kind: 'hermes',
    async getThread(t) { return (await rpc(ctx, 'get_thread', { ...base(), ...ref(t) })).thread || null; },
    async threadState(todo) {
      const r = await rpc(ctx, 'thread_state', { ...base(), threads: todo.map((t) => ({ thread_id: t.id, ...(t.messageIds ? { message_ids: t.messageIds } : {}) })) }, 300_000);
      return r.states && typeof r.states === 'object' ? r.states : {};
    },
    async listLabels() { const r = await rpc(ctx, 'list_labels', base()); return Array.isArray(r.labels) ? r.labels : []; },
    async label(t, names, create) { return (await rpc(ctx, 'label', { ...base(), thread_id: t.id, labels: names, create })).labels || []; },
    async unlabel(t, names) { await rpc(ctx, 'unlabel', { ...base(), thread_id: t.id, labels: names }); },
    async archive(t) { await rpc(ctx, 'archive', { ...base(), ...ref(t) }); },
    async unarchive(t) { await rpc(ctx, 'unarchive', { ...base(), ...ref(t) }); },
    async createDraft(t, draft) { return rpc(ctx, 'create_draft', { ...base(), thread_id: t.id, draft, reply_to_message_id: t.lastMessageId, ...(t.messageIds ? { message_ids: t.messageIds } : {}) }); },
    async send(t, draft) { return rpc(ctx, 'send', { ...base(), thread_id: t.id, draft, reply_to_message_id: t.lastMessageId, ...(t.messageIds ? { message_ids: t.messageIds } : {}) }); },
  };
}

export const GOOGLE_CAPS = Object.freeze({ send: true, preset: 'gmail-api', archive: true, unarchive: true, labels: true, unlabel: true, create_label: true, old: false });

export function gmailClient(ctx) {
  return createGmail({ request: (url, init) => ctx.http.fetch(url, init), log: (m) => ctx.log.warn(m) });
}

function google(ctx, s, st) {
  const gm = gmailClient(ctx);
  const lower = (x) => String(x || '').toLowerCase();
  const idsOf = (names) => names.map((n) => (st?.labels || []).find((l) => !l.system && lower(l.name) === lower(n)));
  /** The draft as an RFC 2822 reply in the thread (In-Reply-To / References from the thread's last message). */
  async function raw(t, draft) {
    const th = await gm.thread(t.id, 'metadata');
    if (!th) throw new MailError('gmail_error', 'the thread is gone from the mailbox');
    return buildRaw({ ...draft, subject: draft.subject || replySubject(t.subject), ...replyHeaders(th) });
  }
  return {
    kind: 'google',
    gmail: gm,
    getThread: guard(async (t) => { const th = await gm.thread(t.id, 'full'); return th ? fullThread(th) : null; }),
    /** Where the threads are now: labels from the minimal format; 404 = deleted. */
    threadState: guard(async (todo) => {
      const out = {};
      for (const t of todo.slice(0, STATE_PER_SYNC)) {
        const th = await gm.thread(t.id, 'minimal');
        if (!th) { out[t.id] = { known: true, exists: false, in_inbox: false, labels: [] }; continue; }
        const labels = [...new Set((th.messages || []).flatMap((m) => m.labelIds || []))];
        out[t.id] = { known: true, exists: true, in_inbox: labels.includes('INBOX'), labels };
      }
      return out;
    }),
    listLabels: guard(() => gm.labels()),
    label: guard(async (t, names, create) => {
      const found = idsOf(names);
      const out = [];
      for (let i = 0; i < names.length; i++) {
        if (found[i]) out.push({ id: found[i].id, name: found[i].name });
        else if (create) out.push(await gm.createLabel(names[i]));
        else throw new MailError('unknown_label', `no label ${names[i]} in the mailbox`);
      }
      if (out.length) await gm.modify(t.id, { add: out.map((x) => x.id) });
      return out;
    }),
    unlabel: guard(async (t, names) => {
      const ids = idsOf(names).filter(Boolean).map((x) => x.id);
      if (ids.length) await gm.modify(t.id, { remove: ids });
    }),
    archive: guard((t) => gm.modify(t.id, { remove: ['INBOX'] })),
    unarchive: guard((t) => gm.modify(t.id, { add: ['INBOX'] })),
    /** A Gmail draft in the thread; the card's earlier draft is updated instead of a second one. */
    createDraft: guard(async (t, draft) => {
      const r = await raw(t, draft);
      const id = (t.draftId && (await gm.updateDraft(t.draftId, t.id, r))) || (await gm.createDraft(t.id, r));
      return { id };
    }),
    /** Exactly this text: the card's Gmail draft updated and sent (so no stale draft stays), else a new message. */
    send: guard(async (t, draft) => {
      const r = await raw(t, draft);
      if (t.draftId && (await gm.updateDraft(t.draftId, t.id, r))) return { id: await gm.sendDraft(t.draftId) };
      return { id: await gm.send(t.id, r) };
    }),
  };
}

/**
 * Google sync: the first time (or with a new search, or an expired cursor) a full list (threads.list, the
 * search from the settings, `maxThreads`, paging), afterwards only what the history names (messages added,
 * labels added or removed, messages deleted). Metadata is fetched only for threads whose historyId changed.
 * Answers { threads (companion summaries of changed threads), seen (ids in the result), states (tracked
 * threads that left the inbox or were deleted), cursor, full }.
 */
export async function googleSync(ctx, s, st) {
  const gm = gmailClient(ctx);
  const q = `${(s.query || '').trim() || 'in:inbox'} newer_than:${s.days}d`;
  const tracked = st.threads;
  // A full list again with a new search, without a cursor, or every FULL_EVERY_S (threads skipped while busy).
  const cursor = st.gmail?.q === q && Date.now() / 1000 - (st.gmail.fullAt || 0) < FULL_EVERY_S ? st.gmail.historyId : null;
  const threads = [];
  const seen = new Set();
  const states = {};
  const meta = async (id) => {
    const th = await gm.thread(id, 'metadata');
    if (!th) return null;
    return summary(th);
  };
  /** A thread from the list or the history: new or changed → its summary; out of the inbox → a state. */
  const take = async (id, { listed = false, historyId = null } = {}) => {
    const t = tracked[id];
    if (listed && t && historyId && t.historyId === historyId) { seen.add(id); return; }
    const x = await meta(id);
    if (!x) { if (t) states[id] = { known: true, exists: false, in_inbox: false, labels: [] }; return; }
    const inInbox = x.labels.includes('INBOX');
    if (listed || (t && inInbox) || (!t && inInbox && x.last_date >= Date.now() / 1000 - s.days * 86400)) {
      threads.push(x);
      seen.add(id);
    }
    if (t && !inInbox) states[id] = { known: true, exists: true, in_inbox: false, labels: x.labels };
  };
  const full = async () => {
    const profile = await gm.profile();
    const list = await gm.listThreads({ q, max: s.maxThreads });
    for (const x of list) await take(String(x.id), { listed: true, historyId: String(x.historyId || '') });
    // Tracked threads the list no longer returns: where are they now? (bounded, oldest check first)
    const todo = Object.values(tracked).filter((t) => !seen.has(t.id) && t.column !== 'done' && t.column !== 'doing' && !t.busy)
      .sort((a, b) => (a.stateAt || 0) - (b.stateAt || 0)).slice(0, STATE_PER_SYNC);
    for (const t of todo) {
      const th = await gm.thread(t.id, 'minimal');
      const labels = th ? [...new Set((th.messages || []).flatMap((m) => m.labelIds || []))] : [];
      states[t.id] = th ? { known: true, exists: true, in_inbox: labels.includes('INBOX'), labels } : { known: true, exists: false, in_inbox: false, labels: [] };
    }
    return { threads, seen, states, cursor: { q, historyId: String(profile.historyId || ''), fullAt: Math.floor(Date.now() / 1000) }, full: true, checked: todo.map((t) => t.id) };
  };
  try {
    if (!cursor) return await full();
    let h;
    try {
      h = await gm.history(cursor);
    } catch (err) {
      if (err.status === 404) { ctx.log.info('gmail history cursor expired: full sync'); return await full(); }
      throw err;
    }
    for (const id of h.changed) await take(String(id));
    // A search of your own: new mails may match it without being in the inbox; its first page tells.
    if (h.added.length && (s.query || '').trim()) {
      for (const x of await gm.listThreads({ q, max: s.maxThreads })) if (!seen.has(String(x.id))) await take(String(x.id), { listed: true, historyId: String(x.historyId || '') });
    }
    return { threads, seen, states, cursor: { q, historyId: h.historyId, fullAt: st.gmail.fullAt }, full: false, checked: [] };
  } catch (err) {
    throw gmailFail(err);
  }
}

/** The labels of the mailbox when they are older than LABELS_TTL_S (google) or every sync (hermes). */
export const labelsDue = (s, st, nowS) => !isGoogle(s) || !st.labelsAt || nowS - st.labelsAt > LABELS_TTL_S;
