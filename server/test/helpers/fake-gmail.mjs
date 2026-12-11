// A fake Gmail REST API (gmail.googleapis.com/gmail/v1/users/me) as a fetch implementation, with the answer
// shapes of the real API: threads.list / threads.get (minimal, metadata, full), history.list (and 404 for a
// cursor that is too old), labels, threads.modify, drafts create / update / send, messages.send, profile;
// errors as { error: { code, message, errors: [{ reason }], status } }. Fictional mailbox, no network.

const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=UTF-8', ...headers } });
const apiError = (code, message, reason, status) => json(code, { error: { code, message, errors: [{ message, domain: 'global', reason }], status } });

/**
 * mail: { [threadId]: [{ id, from, to, cc?, subject, date (s), text? | html? | parts?, labels, rfcId?, references? }] }
 * Answers `.fetch`; `.calls` lists every request; `.mutate()` helpers change the mailbox and write history.
 */
export function fakeGmail({ mail = {}, labels = [], token = 'at-1' } = {}) {
  const st = {
    calls: [],
    drafts: new Map(), // id -> { threadId, raw }
    sent: [], // { threadId, raw, via }
    created: [],
    modifies: [],
    history: [], // { id, type, threadId, messageId }
    historyId: 1000,
    minHistoryId: 1000, // older cursors answer 404
    fail: [], // queued failures: { match: RegExp, status, reason, times }
    labels: [
      { id: 'INBOX', name: 'INBOX', type: 'system' }, { id: 'UNREAD', name: 'UNREAD', type: 'system' }, { id: 'SENT', name: 'SENT', type: 'system' },
      { id: 'DRAFT', name: 'DRAFT', type: 'system' }, { id: 'TRASH', name: 'TRASH', type: 'system' }, { id: 'SPAM', name: 'SPAM', type: 'system' },
      { id: 'CATEGORY_UPDATES', name: 'CATEGORY_UPDATES', type: 'system' },
      ...labels.map((l) => ({ ...l, type: 'user' })),
    ],
    threads: new Map(),
    token,
  };
  let n = 0;
  const msgs = (tid) => st.threads.get(tid)?.messages || [];
  const bump = (type, threadId, messageId) => { st.historyId += 1; st.history.push({ id: st.historyId, type, threadId, messageId }); return st.historyId; };

  for (const [tid, list] of Object.entries(mail)) {
    st.threads.set(tid, { id: tid, messages: list.map((m) => ({ ...m, labels: [...(m.labels || ['INBOX', 'UNREAD'])], historyId: st.historyId })) });
  }

  function payload(m, format, wanted) {
    const headers = [
      { name: 'From', value: m.from }, { name: 'To', value: m.to }, ...(m.cc ? [{ name: 'Cc', value: m.cc }] : []), { name: 'Subject', value: m.subject },
      { name: 'Date', value: new Date(m.date * 1000).toUTCString() }, { name: 'Message-ID', value: m.rfcId || `<${m.id}@mail.example.com>` },
      ...(m.references ? [{ name: 'References', value: m.references }] : []),
    ];
    if (format === 'metadata') return { mimeType: 'multipart/alternative', headers: wanted?.length ? headers.filter((h) => wanted.includes(h.name)) : headers };
    if (m.parts) return { partId: '', mimeType: m.mimeType || 'multipart/mixed', filename: '', headers, body: { size: 0 }, parts: m.parts };
    const isHtml = m.html != null;
    const data = Buffer.from(isHtml ? m.html : m.text || '', m.charset === 'iso-8859-1' ? 'latin1' : 'utf8').toString('base64url');
    return { partId: '', mimeType: isHtml ? 'text/html' : 'text/plain', filename: '', headers: [...headers, { name: 'Content-Type', value: `${isHtml ? 'text/html' : 'text/plain'}; charset="${m.charset || 'UTF-8'}"` }], body: { size: data.length, data } };
  }
  function message(m, tid, format, wanted) {
    return {
      id: m.id, threadId: tid, labelIds: [...m.labels], snippet: String(m.text || m.html || '').replace(/<[^>]+>/g, '').replace(/'/g, '&#39;').slice(0, 100),
      historyId: String(m.historyId), internalDate: String(m.date * 1000), sizeEstimate: 1234,
      ...(format === 'minimal' ? {} : { payload: payload(m, format, wanted) }),
    };
  }
  const threadHistory = (tid) => String(Math.max(...msgs(tid).map((m) => m.historyId)));
  const inQuery = (tid, q) => {
    const labels = new Set(msgs(tid).flatMap((m) => m.labels));
    const days = Number(/newer_than:(\d+)d/.exec(q || '')?.[1] || 0);
    if (days && Math.max(...msgs(tid).map((m) => m.date)) < Date.now() / 1000 - days * 86400) return false;
    if (/in:inbox/.test(q || '')) return labels.has('INBOX');
    const label = /label:(\S+)/.exec(q || '')?.[1];
    if (label) return [...labels].some((id) => st.labels.find((l) => l.id === id)?.name.toLowerCase() === label.toLowerCase());
    return !labels.has('TRASH') && !labels.has('SPAM');
  };

  st.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    const p = u.pathname.replace(/^\/gmail\/v1\/users\/me/, '');
    st.calls.push({ method, path: p, query: Object.fromEntries([...u.searchParams.keys()].map((k) => [k, u.searchParams.getAll(k).length > 1 ? u.searchParams.getAll(k) : u.searchParams.get(k)])), body });
    if (u.host !== 'gmail.googleapis.com') throw new Error(`fake gmail: unexpected host ${u.host}`);
    if ((init.headers || {}).authorization !== `Bearer ${st.token}`) return apiError(401, 'Request had invalid authentication credentials.', 'authError', 'UNAUTHENTICATED');
    const f = st.fail.find((x) => x.match.test(`${method} ${p}`) && x.times > 0);
    if (f) { f.times -= 1; return f.status === 429 ? apiError(429, 'Resource has been exhausted (e.g. check quota).', 'rateLimitExceeded', 'RESOURCE_EXHAUSTED') : apiError(f.status, 'Backend Error', f.reason || 'backendError', 'UNAVAILABLE'); }
    let m;
    if (p === '/profile') return json(200, { emailAddress: 'me@example.com', messagesTotal: 42, threadsTotal: 20, historyId: String(st.historyId) });
    if (p === '/threads' && method === 'GET') {
      const q = u.searchParams.get('q');
      const max = Number(u.searchParams.get('maxResults') || 100);
      const all = [...st.threads.keys()].filter((tid) => inQuery(tid, q)).sort((a, b) => Math.max(...msgs(b).map((x) => x.date)) - Math.max(...msgs(a).map((x) => x.date)));
      const start = Number(u.searchParams.get('pageToken') || 0);
      const page = all.slice(start, start + max);
      return json(200, { threads: page.map((tid) => ({ id: tid, snippet: msgs(tid).at(-1).text?.slice(0, 50) || '', historyId: threadHistory(tid) })), ...(start + max < all.length ? { nextPageToken: String(start + max) } : {}), resultSizeEstimate: all.length });
    }
    if ((m = p.match(/^\/threads\/([^/]+)$/)) && method === 'GET') {
      const tid = decodeURIComponent(m[1]);
      if (!st.threads.has(tid)) return apiError(404, 'Requested entity was not found.', 'notFound', 'NOT_FOUND');
      const format = u.searchParams.get('format') || 'full';
      return json(200, { id: tid, historyId: threadHistory(tid), messages: msgs(tid).map((x) => message(x, tid, format, u.searchParams.getAll('metadataHeaders'))) });
    }
    if ((m = p.match(/^\/threads\/([^/]+)\/modify$/)) && method === 'POST') {
      const tid = decodeURIComponent(m[1]);
      if (!st.threads.has(tid)) return apiError(404, 'Requested entity was not found.', 'notFound', 'NOT_FOUND');
      st.modifies.push({ threadId: tid, add: body.addLabelIds || [], remove: body.removeLabelIds || [] });
      for (const x of msgs(tid)) {
        x.labels = [...new Set([...x.labels.filter((l) => !(body.removeLabelIds || []).includes(l)), ...(body.addLabelIds || [])])];
        x.historyId = bump('labels', tid, x.id);
      }
      return json(200, { id: tid, historyId: threadHistory(tid), messages: msgs(tid).map((x) => ({ id: x.id, labelIds: x.labels })) });
    }
    if (p === '/history' && method === 'GET') {
      const start = Number(u.searchParams.get('startHistoryId'));
      if (!start || start < st.minHistoryId) return apiError(404, 'Requested entity was not found.', 'notFound', 'NOT_FOUND');
      const types = u.searchParams.getAll('historyTypes');
      const items = st.history.filter((h) => h.id > start).map((h) => {
        const msg = { id: h.messageId, threadId: h.threadId };
        const x = msgs(h.threadId).find((y) => y.id === h.messageId);
        const entry = { id: String(h.id), messages: [msg] };
        if (h.type === 'added' && types.includes('messageAdded')) entry.messagesAdded = [{ message: { ...msg, labelIds: x?.labels || [] } }];
        if (h.type === 'labels' && types.includes('labelRemoved')) entry.labelsRemoved = [{ message: { ...msg, labelIds: x?.labels || [] }, labelIds: ['INBOX'] }];
        if (h.type === 'deleted' && types.includes('messageDeleted')) entry.messagesDeleted = [{ message: msg }];
        return entry;
      });
      return json(200, { ...(items.length ? { history: items } : {}), historyId: String(st.historyId) });
    }
    if (p === '/labels' && method === 'GET') return json(200, { labels: st.labels.map((l) => ({ id: l.id, name: l.name, type: l.type, ...(l.type === 'user' ? { messageListVisibility: 'show', labelListVisibility: 'labelShow' } : {}) })) });
    if (p === '/labels' && method === 'POST') {
      if (st.labels.some((l) => l.name.toLowerCase() === body.name.toLowerCase())) return apiError(409, 'Label name exists or conflicts', 'duplicate', 'ALREADY_EXISTS');
      const l = { id: `Label_${100 + st.labels.length}`, name: body.name, type: 'user' };
      st.labels.push(l);
      st.created.push(l);
      return json(200, { ...l, messageListVisibility: body.messageListVisibility, labelListVisibility: body.labelListVisibility });
    }
    if (p === '/drafts' && method === 'POST') {
      const id = `r-${++n}`;
      st.drafts.set(id, { threadId: body.message.threadId, raw: body.message.raw });
      return json(200, { id, message: { id: `dm-${n}`, threadId: body.message.threadId, labelIds: ['DRAFT'] } });
    }
    if ((m = p.match(/^\/drafts\/([^/]+)$/)) && method === 'PUT') {
      const id = decodeURIComponent(m[1]);
      if (!st.drafts.has(id)) return apiError(404, 'Requested entity was not found.', 'notFound', 'NOT_FOUND');
      st.drafts.set(id, { threadId: body.message.threadId, raw: body.message.raw });
      return json(200, { id, message: { id: `dm-${n}`, threadId: body.message.threadId, labelIds: ['DRAFT'] } });
    }
    if (p === '/drafts/send' && method === 'POST') {
      const d = st.drafts.get(body.id);
      if (!d) return apiError(404, 'Requested entity was not found.', 'notFound', 'NOT_FOUND');
      st.drafts.delete(body.id);
      st.sent.push({ ...d, via: 'draft' });
      return json(200, { id: `sent-${++n}`, threadId: d.threadId, labelIds: ['SENT'] });
    }
    if (p === '/messages/send' && method === 'POST') {
      st.sent.push({ threadId: body.threadId, raw: body.raw, via: 'message' });
      return json(200, { id: `sent-${++n}`, threadId: body.threadId, labelIds: ['SENT'] });
    }
    return apiError(404, `fake gmail: no route ${method} ${p}`, 'notFound', 'NOT_FOUND');
  };

  /** A new message arrives in a thread (new thread when unknown): history messageAdded. */
  st.receive = (tid, m) => {
    if (!st.threads.has(tid)) st.threads.set(tid, { id: tid, messages: [] });
    const msg = { ...m, labels: [...(m.labels || ['INBOX', 'UNREAD'])] };
    st.threads.get(tid).messages.push(msg);
    msg.historyId = bump('added', tid, m.id);
  };
  /** The user archives / labels in Gmail: labels change, history labelRemoved / labelAdded. */
  st.relabel = (tid, { add = [], remove = [] }) => {
    for (const x of msgs(tid)) { x.labels = [...new Set([...x.labels.filter((l) => !remove.includes(l)), ...add])]; x.historyId = bump('labels', tid, x.id); }
  };
  /** The user deletes a thread for good: history messageDeleted, threads.get 404. */
  st.remove = (tid) => { const ids = msgs(tid).map((x) => x.id); st.threads.delete(tid); for (const id of ids) bump('deleted', tid, id); };
  st.decode = (raw) => Buffer.from(raw, 'base64url').toString('utf8');
  st.b64url = b64url;
  return st;
}
