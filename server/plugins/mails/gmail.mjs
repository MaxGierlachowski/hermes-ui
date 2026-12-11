// The Mails plugin's own Gmail connection (connector "google", ADR 0024): the Gmail REST API over
// ctx.http.fetch with the plugin's OAuth token (scope gmail.modify). Reads threads and the history (what
// changed since the last sync), keeps labels and the inbox in step, writes drafts in the thread and sends.
// Never deletes, trashes, marks as spam or as read. Results have the companion's shapes (hermes-ui-mail), so
// the rest of the plugin does not care which connector it talks to. No Node APIs: runs in the app's demo too.

export const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
export const META_HEADERS = ['From', 'To', 'Cc', 'Subject', 'Date', 'Message-ID', 'References', 'In-Reply-To'];
const SYSTEM = /^(INBOX|UNREAD|STARRED|IMPORTANT|SENT|DRAFT|SPAM|TRASH|CHAT|CATEGORY_.*)$/;
const RETRIES = 4;
const HISTORY_PAGES = 20;
const LIST_PAGE = 100;

export class GmailError extends Error {
  constructor(status, message, reason = '') {
    super(message);
    this.name = 'GmailError';
    this.status = status;
    this.reason = reason;
  }
}

// ---------- bytes, base64url, charsets ----------
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = Object.fromEntries([...B64].map((c, i) => [c, i]));
export function bytesToBase64(bytes, url = false) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? B64[n & 63] : '=');
  }
  return url ? out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : out;
}
export function base64ToBytes(s) {
  const clean = String(s || '').replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let n = 0;
  let bits = 0;
  let j = 0;
  for (const c of clean) {
    n = (n << 6) | B64_INDEX[c];
    bits += 6;
    if (bits >= 8) { bits -= 8; out[j++] = (n >> bits) & 255; }
  }
  return out.subarray(0, j);
}
const utf8 = (s) => new TextEncoder().encode(String(s));
/** Text of `bytes` in `charset` (unknown charsets as UTF-8, broken bytes replaced). */
export function decodeBytes(bytes, charset = 'utf-8') {
  const cs = String(charset || 'utf-8').trim().replace(/^["']|["']$/g, '').toLowerCase();
  try { return new TextDecoder(cs === 'us-ascii' || cs === 'ascii' ? 'windows-1252' : cs).decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

/** RFC 2047 encoded words in a header ("=?UTF-8?B?…?=", "=?ISO-8859-1?Q?…?="), decoded. */
export function decodeWords(s) {
  return String(s || '').replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, '$1').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, cs, enc, text) => {
    if (enc.toUpperCase() === 'B') return decodeBytes(base64ToBytes(text), cs);
    const bytes = [];
    const q = text.replace(/_/g, ' ');
    for (let i = 0; i < q.length; i++) {
      if (q[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(q.slice(i + 1, i + 3))) { bytes.push(parseInt(q.slice(i + 1, i + 3), 16)); i += 2; } else bytes.push(q.charCodeAt(i) & 255);
    }
    return decodeBytes(new Uint8Array(bytes), cs);
  });
}

/** A header value for the wire: ASCII as it is, anything else as RFC 2047 B-words (UTF-8, short chunks). */
export function encodeWord(s) {
  const v = String(s || '').replace(/[\r\n]+/g, ' ');
  if (/^[\x20-\x7e]*$/.test(v)) return v;
  const words = [];
  let chunk = '';
  for (const ch of v) {
    if (utf8(chunk + ch).length > 45) { words.push(chunk); chunk = ''; }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${bytesToBase64(utf8(w))}?=`).join(' ');
}

// ---------- reading messages ----------
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', zwnj: '', zwj: '',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', ecirc: 'ê', aacute: 'á', agrave: 'à',
  acirc: 'â', ccedil: 'ç', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', Eacute: 'É', euro: '€', pound: '£', copy: '©', reg: '®', trade: '™',
  hellip: '…', mdash: '—', ndash: '–', laquo: '«', raquo: '»', bdquo: '„', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', sbquo: '‚', bull: '•', middot: '·',
};
export const decodeEntities = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
  return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
});

/** HTML as plain text: no scripts or styles, blocks as lines, links kept as "text (url)". */
export function htmlToText(html) {
  return decodeEntities(String(html || '')
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => { const t = text.replace(/<[^>]+>/g, '').trim(); return /^https?:/i.test(href) && t && !t.includes(href) ? `${t} (${href})` : t || href; })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/(p|div|tr|h[1-6]|ul|ol|table|blockquote|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const header = (headers, name) => decodeWords((headers || []).find((h) => String(h.name).toLowerCase() === name.toLowerCase())?.value || '');
const charsetOf = (part) => (/charset\s*=\s*"?([^";\s]+)/i.exec(header(part.headers, 'Content-Type'))?.[1] || 'utf-8');

/** The text of a message payload: text/plain preferred, else HTML as text; attachments as name and size. */
export function partsOf(payload) {
  const plain = [];
  const html = [];
  const attachments = [];
  const walk = (p, depth = 0) => {
    if (!p || depth > 20) return;
    const type = String(p.mimeType || '').toLowerCase();
    const disposition = header(p.headers, 'Content-Disposition').toLowerCase();
    if (p.filename || p.body?.attachmentId || disposition.startsWith('attachment')) {
      if (p.filename || p.body?.attachmentId) attachments.push({ name: decodeWords(p.filename || 'attachment'), size: Number(p.body?.size) || 0, type });
      if (!type.startsWith('multipart/')) return;
    }
    if (type.startsWith('multipart/')) { for (const c of p.parts || []) walk(c, depth + 1); return; }
    if (!p.body?.data) return;
    const text = decodeBytes(base64ToBytes(p.body.data), charsetOf(p));
    if (type === 'text/plain' || (!type && !p.parts)) plain.push(text);
    else if (type === 'text/html') html.push(text);
  };
  walk(payload);
  const text = plain.length ? plain.join('\n\n') : html.length ? html.map(htmlToText).join('\n\n') : '';
  return { text: text.replace(/\r\n?/g, '\n').trim(), attachments };
}

const ADDR = /[^\s<>,;"']+@[^\s<>,;"']+/g;
const emails = (s) => (String(s || '').match(ADDR) || []).map((x) => x.toLowerCase());
const secs = (m) => (Number(m.internalDate) > 0 ? Math.floor(Number(m.internalDate) / 1000) : null);
export const normSubject = (s) => String(s || '').replace(/^\s*((re|aw|fwd?|wg)\s*(\[\d+\])?:\s*)+/i, '').trim();

/** One Gmail message (format full or metadata) in the companion's shape, plus its RFC 822 ids for replies. */
export function message(m) {
  const h = m.payload?.headers || [];
  const { text, attachments } = m.payload?.body?.data || m.payload?.parts ? partsOf(m.payload) : { text: '', attachments: [] };
  const att = attachments.length ? `\n\n[${attachments.map((a) => `${a.name} (${Math.max(1, Math.round(a.size / 1024))} KB)`).join(', ')}]` : '';
  return {
    id: String(m.id), from: header(h, 'From'), to: header(h, 'To'), cc: header(h, 'Cc'), subject: header(h, 'Subject'),
    date: secs(m), text: (text || decodeEntities(m.snippet || '')) + att, attachments,
    rfc_id: header(h, 'Message-ID'), references: header(h, 'References'), labels: Array.isArray(m.labelIds) ? m.labelIds.map(String) : [],
  };
}

/** A thread (format metadata or full) as the companion's list summary. */
export function summary(thread) {
  const msgs = (thread.messages || []).map((m) => ({ m, x: message({ ...m, payload: { headers: m.payload?.headers || [] } }) }));
  const last = msgs.at(-1);
  const labels = [...new Set((thread.messages || []).flatMap((m) => m.labelIds || []).map(String))];
  const people = [...new Set(msgs.flatMap(({ x }) => [x.from, ...String(x.to).split(','), ...String(x.cc).split(',')]).map((s) => s.trim()).filter((s) => emails(s).length))];
  return {
    id: String(thread.id), subject: normSubject(msgs[0]?.x.subject || last?.x.subject || ''), from: last?.x.from || '',
    participants: people.slice(0, 30), last_date: last ? last.x.date : null, last_message_id: last ? last.x.id : `${thread.id}@`,
    unread: (thread.messages || []).some((m) => (m.labelIds || []).includes('UNREAD')), snippet: decodeEntities(last?.m.snippet || ''),
    message_count: msgs.length, message_ids: msgs.map(({ x }) => x.id).slice(-30), labels, history_id: String(thread.historyId || ''),
  };
}

/** A thread (format full) for the analysis: oldest first, at most the newest 30 messages. */
export function fullThread(thread) {
  const msgs = (thread.messages || []).map(message).sort((a, b) => (a.date || 0) - (b.date || 0)).slice(-30);
  const s = summary(thread);
  return { id: s.id, subject: s.subject, participants: s.participants, last_message_id: s.last_message_id, last_date: s.last_date,
    messages: msgs.map(({ id, from, to, cc, date, subject, text }) => ({ id, from, to, cc, date, subject, text })) };
}

// ---------- writing messages ----------
const wrap = (s, n = 76) => s.replace(new RegExp(`(.{${n}})`, 'g'), '$1\r\n').replace(/\r\n$/, '');
/** Reply headers for a thread: In-Reply-To = the last message's Message-ID, References = its chain plus it. */
export function replyHeaders(thread) {
  const msgs = (thread?.messages || []).map((m) => ({ id: header(m.payload?.headers, 'Message-ID'), refs: header(m.payload?.headers, 'References'), date: Number(m.internalDate) || 0, draft: (m.labelIds || []).includes('DRAFT') }))
    .filter((m) => !m.draft).sort((a, b) => a.date - b.date);
  const last = msgs.findLast((m) => m.id);
  if (!last) return {};
  const refs = [...new Set([...String(last.refs).split(/\s+/).filter((x) => /^<[^<>\s]+>$/.test(x)), last.id])].slice(-20);
  return { inReplyTo: last.id, references: refs.join(' ') };
}

/** An RFC 2822 message (UTF-8 text, base64 body) as base64url for the API's `raw`. */
export function buildRaw({ to, cc, subject, body, inReplyTo, references, date = new Date() }) {
  const clean = (v) => String(v || '').replace(/[\r\n]+/g, ' ').trim();
  const lines = [
    `To: ${clean(to)}`,
    ...(clean(cc) ? [`Cc: ${clean(cc)}`] : []),
    `Subject: ${encodeWord(clean(subject))}`,
    ...(inReplyTo ? [`In-Reply-To: ${clean(inReplyTo)}`] : []),
    ...(references ? [`References: ${clean(references)}`] : []),
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(bytesToBase64(utf8(String(body || '').replace(/\r?\n/g, '\r\n')))),
  ];
  return bytesToBase64(utf8(lines.join('\r\n')), true);
}

export const replySubject = (s) => (/^\s*(re|aw):/i.test(s || '') ? String(s) : `Re: ${normSubject(s)}`);
export const isSystemLabel = (id, type) => type === 'system' || SYSTEM.test(String(id));

// ---------- the API ----------
/**
 * @param {object} o
 * @param {(url: string, init: object) => Promise<{ status: number, ok: boolean, headers: object, text: string }>} o.request  ctx.http.fetch
 * @param {(ms: number) => Promise<void>} [o.sleep]
 * @param {(msg: string) => void} [o.log]
 */
export function createGmail({ request, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} }) {
  const qs = (query) => {
    const parts = [];
    for (const [k, v] of Object.entries(query || {})) {
      if (v == null || v === '') continue;
      for (const x of Array.isArray(v) ? v : [v]) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(x)}`);
    }
    return parts.length ? `?${parts.join('&')}` : '';
  };

  /** One call; 429, 5xx and rate-limit 403s are retried with backoff (Retry-After when given). */
  async function call(method, path, { query, body } = {}) {
    const url = `${API}${path}${qs(query)}`;
    for (let attempt = 0; ; attempt++) {
      const r = await request(url, { method, oauth: true, headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      let data = null;
      try { data = r.text ? JSON.parse(r.text) : {}; } catch { data = null; }
      if (r.ok) return data || {};
      const err = data?.error || {};
      const reason = err.errors?.[0]?.reason || err.status || '';
      const limited = r.status === 429 || r.status >= 500 || (r.status === 403 && /rateLimit|userRateLimit|backendError/i.test(reason));
      if (limited && attempt < RETRIES - 1) {
        const after = Number(r.headers?.['retry-after']);
        const ms = Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 30_000) : Math.min(500 * 2 ** attempt, 8000);
        log(`gmail ${method} ${path.split('?')[0]}: ${r.status}, retrying in ${ms} ms`);
        await sleep(ms);
        continue;
      }
      throw new GmailError(r.status, `Gmail ${r.status}: ${String(err.message || reason || r.text || '').slice(0, 300)}`, reason);
    }
  }

  return {
    call,
    profile: () => call('GET', '/profile'),

    /** Thread ids (with historyId and snippet) for a search, newest first, up to `max`. */
    async listThreads({ q, max }) {
      const out = [];
      let pageToken;
      while (out.length < max) {
        const r = await call('GET', '/threads', { query: { q, maxResults: Math.min(LIST_PAGE, max - out.length), pageToken } });
        out.push(...(r.threads || []));
        pageToken = r.nextPageToken;
        if (!pageToken) break;
      }
      return out.slice(0, max);
    },

    /** One thread: format metadata (headers only), minimal (labels) or full (bodies). 404 → null. */
    async thread(id, format = 'metadata') {
      try {
        return await call('GET', `/threads/${encodeURIComponent(id)}`, { query: { format, ...(format === 'metadata' ? { metadataHeaders: META_HEADERS } : {}) } });
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    },

    /**
     * What changed since `startHistoryId`: thread ids with new messages, label changes or deletions, whether any
     * message was added, and the new cursor. A cursor that is too old answers 404 (GmailError status 404).
     */
    async history(startHistoryId) {
      const changed = new Set();
      const added = new Set();
      let historyId = String(startHistoryId);
      let pageToken;
      for (let i = 0; i < HISTORY_PAGES; i++) {
        const r = await call('GET', '/history', { query: { startHistoryId, historyTypes: ['messageAdded', 'messageDeleted', 'labelAdded', 'labelRemoved'], maxResults: 500, pageToken } });
        for (const h of r.history || []) {
          for (const x of h.messagesAdded || []) { if (x.message?.threadId) { changed.add(x.message.threadId); added.add(x.message.threadId); } }
          for (const k of ['messagesDeleted', 'labelsAdded', 'labelsRemoved']) for (const x of h[k] || []) if (x.message?.threadId) changed.add(x.message.threadId);
        }
        if (r.historyId) historyId = String(r.historyId);
        pageToken = r.nextPageToken;
        if (!pageToken) break;
      }
      return { changed: [...changed], added: [...added], historyId };
    },

    async labels() {
      const r = await call('GET', '/labels');
      return (r.labels || []).map((l) => ({ id: String(l.id), name: String(l.name || l.id), system: isSystemLabel(l.id, l.type) }));
    },
    async createLabel(name) {
      const r = await call('POST', '/labels', { body: { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' } });
      return { id: String(r.id), name: String(r.name || name) };
    },
    /** Labels of a whole thread: add / remove label ids (archive = remove INBOX). */
    modify: (threadId, { add = [], remove = [] }) => call('POST', `/threads/${encodeURIComponent(threadId)}/modify`, { body: { addLabelIds: add, removeLabelIds: remove } }),

    createDraft: async (threadId, raw) => (await call('POST', '/drafts', { body: { message: { threadId, raw } } })).id,
    /** null when the draft is gone (sent or deleted in Gmail meanwhile). */
    async updateDraft(draftId, threadId, raw) {
      try { return (await call('PUT', `/drafts/${encodeURIComponent(draftId)}`, { body: { id: draftId, message: { threadId, raw } } })).id; } catch (err) { if (err.status === 404) return null; throw err; }
    },
    sendDraft: async (draftId) => (await call('POST', '/drafts/send', { body: { id: draftId } })).id,
    send: async (threadId, raw) => (await call('POST', '/messages/send', { body: { threadId, raw } })).id,
  };
}
