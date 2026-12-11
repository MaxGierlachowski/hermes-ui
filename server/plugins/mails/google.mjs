// The Mails plugin's Google provider (providers.mjs, ADR 0024): the plugin's own Gmail connection, the Gmail
// REST API (gmail.mjs) over ctx.http.fetch with the plugin's OAuth token (scope gmail.modify). The first sync
// lists the search, later ones read only the history; archive and labels through threads.modify, drafts in the
// thread, send. Never deletes, trashes, marks as spam or as read.
import { MailError } from './errors.mjs';
import { createGmail, GmailError, buildRaw, fullThread, replyHeaders, summary, replySubject } from './gmail.mjs';

// Per sync: tracked threads the full list no longer returns whose state in the mailbox is checked.
export const STATE_PER_SYNC = 20;
const FULL_EVERY_S = 6 * 3600;

/** Gmail and OAuth failures as MailErrors: not connected / reconnect → setup, the rest an error. */
function gmailFail(err) {
  if (err instanceof MailError) return err;
  if (err?.code === 'reconnect') return new MailError('not_connected', err.message);
  if (err instanceof GmailError || err?.name === 'GmailError') {
    if (err.status === 403 && /insufficient|scope|PERMISSION_DENIED/i.test(`${err.reason} ${err.message}`)) return new MailError('scope', err.message);
    if (err.status === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used/i.test(`${err.reason} ${err.message}`)) return new MailError('api_disabled', err.message);
    return new MailError('mail_error', err.message);
  }
  return new MailError(err?.status === 504 || err?.status === 502 ? 'network' : 'mail_error', String(err?.message || err));
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (err) { throw gmailFail(err); } };

const gmailClient = (ctx) => createGmail({ request: (url, init) => ctx.http.fetch(url, init), log: (m) => ctx.log.warn(m) });
const labelsOf = (th) => [...new Set((th.messages || []).flatMap((m) => m.labelIds || []))];
const stateOf = (th) => (th ? { known: true, exists: true, in_inbox: labelsOf(th).includes('INBOX'), labels: labelsOf(th) } : { known: true, exists: false, in_inbox: false, labels: [] });

/** A client id and a connection, else the setup step that is missing (null = ready). */
async function ready(ctx, s) {
  if (!String(s.googleClientId || '').trim()) return new MailError('setup', 'Enter the Google OAuth client ID and secret, then connect Google');
  const o = await ctx.oauth.status();
  if (o.needsReconnect) return new MailError('not_connected', `Reconnect Google${o.account ? ` (${o.account})` : ''} in Settings → Plugins → Mails`);
  if (!o.connected) return new MailError('not_connected', 'Connect Google in Settings → Plugins → Mails');
  return null;
}

/**
 * The first time (or with a new search, or an expired cursor, or every FULL_EVERY_S) a full list (threads.list,
 * the search from the settings, `maxThreads`, paging), afterwards only what the history names (messages added,
 * labels added or removed, messages deleted). Metadata is fetched only for threads whose historyId changed.
 */
async function sync(ctx, s, st) {
  const gm = gmailClient(ctx);
  const q = `${(s.query || '').trim() || 'in:inbox'} newer_than:${s.days}d`;
  const tracked = st.threads;
  const cursor = st.cursor?.q === q && Date.now() / 1000 - (st.cursor.fullAt || 0) < FULL_EVERY_S ? st.cursor.historyId : null;
  const threads = [];
  const seen = new Set();
  const states = {};
  /** A thread from the list or the history: new or changed → its summary; out of the inbox → a state. */
  const take = async (id, { listed = false, historyId = null } = {}) => {
    const t = tracked[id];
    if (listed && t && historyId && t.historyId === historyId) { seen.add(id); return; }
    const th = await gm.thread(id, 'metadata');
    if (!th) { if (t) states[id] = stateOf(null); return; }
    const x = summary(th);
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
    for (const t of todo) states[t.id] = stateOf(await gm.thread(t.id, 'minimal'));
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
    return { threads, seen, states, cursor: { q, historyId: h.historyId, fullAt: st.cursor.fullAt }, full: false, checked: [] };
  } catch (err) {
    throw gmailFail(err);
  }
}

function mailbox(ctx, s, st) {
  const gm = gmailClient(ctx);
  const lower = (x) => String(x || '').toLowerCase();
  const idsOf = (names) => names.map((n) => (st?.labels || []).find((l) => !l.system && lower(l.name) === lower(n)));
  /** The draft as an RFC 2822 reply in the thread (In-Reply-To / References from the thread's last message). */
  async function raw(t, draft) {
    const th = await gm.thread(t.id, 'metadata');
    if (!th) throw new MailError('mail_error', 'the thread is gone from the mailbox');
    return buildRaw({ ...draft, subject: draft.subject || replySubject(t.subject), ...replyHeaders(th) });
  }
  return {
    getThread: guard(async (t) => { const th = await gm.thread(t.id, 'full'); return th ? fullThread(th) : null; }),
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

export default Object.freeze({ id: 'google', ready, sync, mailbox });
