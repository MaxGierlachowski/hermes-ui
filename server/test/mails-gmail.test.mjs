// The Mails plugin with its own Gmail connection (connector "google", ADR 0024) against a fake Gmail API with
// the real answer shapes (helpers/fake-gmail.mjs): the first full list, then only the history; changes made in
// Gmail (archived, deleted, a new message) on the board; MIME (plain, HTML, charsets, attachments, RFC 2047);
// drafts in the thread with In-Reply-To / References; send with the approval; labels; 429 backoff; Hermes only
// for the AI (never a mailbox RPC) and the mailbox working while Hermes is away; not connected / reconnect.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPluginCore } from '../src/plugins/core.mjs';
import { loadBundledPlugins, netFetch } from '../src/plugins/host.mjs';
import { fakeGmail } from './helpers/fake-gmail.mjs';
import * as gmail from '../plugins/mails/gmail.mjs';

const PLUGINS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins');
const NOW = Math.floor(Date.now() / 1000);
const clone = (v) => JSON.parse(JSON.stringify(v));

const MAIL = () => ({
  t1: [
    { id: 'm1', from: 'Alex Example <alex@example.com>', to: 'me@example.com', subject: 'Lunch on Friday?', date: NOW - 7200, text: 'Shall we have lunch on Friday at noon?', rfcId: '<m1@mail.example.com>' },
    { id: 'm2', from: 'me@example.com', to: 'alex@example.com', subject: 'Re: Lunch on Friday?', date: NOW - 3600, text: 'Sounds good, where?', rfcId: '<m2@mail.example.com>', references: '<m1@mail.example.com>', labels: ['SENT'] },
    { id: 'm3', from: 'Alex Example <alex@example.com>', to: 'me@example.com', subject: 'Re: Lunch on Friday?', date: NOW - 1800, text: 'The place around the corner?', rfcId: '<m3@mail.example.com>', references: '<m1@mail.example.com> <m2@mail.example.com>' },
  ],
  t2: [{ id: 'm4', from: '=?UTF-8?B?QsO8cm8gTcO8bGxlcg==?= <office@example.org>', to: 'me@example.com', subject: '=?ISO-8859-1?Q?Rechnung_f=FCr_November?=', date: NOW - 5000, html: '<html><head><style>p{color:red}</style></head><body><p>Ihre Rechnung ist <b>da</b>.</p><p>Gr&uuml;&szlig;e &amp; Dank</p><script>alert(1)</script></body></html>' }],
  t3: [{ id: 'm5', from: 'news@example.net', to: 'me@example.com', subject: 'Weekly news', date: NOW - 9000, text: 'Nothing to do here.' }],
  old: [{ id: 'm6', from: 'old@example.net', to: 'me@example.com', subject: 'Ancient', date: NOW - 40 * 86400, text: 'Long ago.' }],
  arch: [{ id: 'm7', from: 'x@example.net', to: 'me@example.com', subject: 'Already archived', date: NOW - 100, text: 'Not in the inbox.', labels: [] }],
});

/** The companion in Hermes: only the AI methods; any mailbox method is a test failure. */
function companion() {
  const st = { calls: [], connected: true };
  st.call = async (method, params) => {
    const m = method.replace(/^plugin\.hermes-ui-mail\./, '');
    st.calls.push([m, clone(params)]);
    if (m === 'analyze') {
      const last = params.thread.messages.at(-1);
      return { ok: true, analysis: { summary: `About ${params.thread.subject}: ${last.text.slice(0, 40)}`, proposed_actions: [], needs_reply: true, language: 'en', labels: (params.labels || []).filter((x) => x === 'Customers'),
        draft: { to: (last.from.match(/[^\s<>]+@[^\s<>]+/) || ['alex@example.com'])[0], cc: '', subject: `Re: ${params.thread.subject}`, body: 'Gerne, bis Freitag! Grüße' } } };
    }
    if (m === 'classify_labels') return { ok: true, labels: [] };
    throw new Error(`mailbox RPC ${m} must not be called with connector google`);
  };
  return st;
}

async function setup({ settings = {}, connected = true, mail = MAIL(), labels = [{ id: 'L1', name: 'Customers' }, { id: 'L2', name: 'Invoices' }], tokens } = {}) {
  const [mails] = (await loadBundledPlugins(PLUGINS)).filter((p) => p.manifest.id === 'mails');
  const fake = fakeGmail({ mail, labels });
  const hermes = companion();
  const mem = new Map();
  const inbox = [];
  const audits = [];
  const tokenStore = { mails: tokens ?? (connected ? { access_token: 'at-1', refresh_token: 'rt-1', expires_at: Date.now() + 3600_000, account: 'me@example.com', connected_at: 1 } : null) };
  const secrets = { googleClientSecret: 'shh' };
  const core = createPluginCore({
    plugins: [mails],
    deps: {
      config: { load: () => ({ plugins: { mails: { enabled: true, granted: mails.manifest.capabilities, settings: { connector: 'google', googleClientId: 'cid', interval: 0, ...settings } } } }), save: () => {} },
      secrets: { get: (_, k) => secrets[k] || null, has: (_, k) => !!secrets[k], set: () => {} },
      storage: () => ({ get: async (k) => clone(mem.get(k) ?? null), set: async (k, v) => { mem.set(k, clone(v)); }, delete: async (k) => { mem.delete(k); }, list: async () => [...mem.keys()] }),
      broadcast: () => {}, inbox: (e) => { inbox.push(e); return e; }, push: () => {}, audit: (a) => { audits.push(a); },
      hermes: { connected: () => hermes.connected, chat: async () => ({ sessionId: 'draft:1' }), call: hermes.call },
      hash: (s) => s, token: () => `tok-${Math.random()}`, log: () => {},
      fetch: (url, init, opts) => netFetch(fake.fetch, url, init, opts),
      oauth: {
        tokens: { get: (id) => tokenStore[id] || null, set: (id, v) => { tokenStore[id] = v; } },
        random: () => 'r'.repeat(32), sha256: (s) => s, redirectUri: () => 'http://127.0.0.1:8787/api/plugins/mails/oauth/callback',
      },
    },
  });
  await core.startAll();
  const h = (method, p, body = null) => core.handle(method, p, body, { actor: 'test', query: new URLSearchParams('lang=en') });
  const board = async () => (await h('GET', '/api/plugins/mails/tabs/mails')).body;
  const card = async (id) => (await board()).cards.find((c) => c.id === id);
  const sync = () => h('POST', '/api/plugins/mails/tabs/mails/actions/sync', {});
  return { core, h, board, card, sync, fake, hermes, inbox, audits, mem, tokenStore };
}

async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 15));
  }
}
const calls = (fake, re) => fake.calls.filter((c) => re.test(`${c.method} ${c.path}`));
const forbidden = (fake) => fake.calls.filter((c) => c.method === 'DELETE' || /\/trash|\/untrash|batchDelete|\/delete/.test(c.path)
  || [...(c.body?.addLabelIds || []), ...(c.body?.removeLabelIds || [])].some((l) => ['TRASH', 'SPAM', 'UNREAD'].includes(l)));

describe('Gmail connector: sync', () => {
  test('first sync: the inbox search (days back), metadata per thread, cards in New, analysed from the full thread', async () => {
    const m = await setup();
    await until(async () => (await m.board()).cards.length === 3);
    const list = calls(m.fake, /^GET \/threads$/)[0];
    assert.equal(list.query.q, 'in:inbox newer_than:7d');
    assert.equal(list.query.maxResults, '30');
    const ids = (await m.board()).cards.map((c) => c.id).sort();
    assert.deepEqual(ids, ['t1', 't2', 't3']); // not the old one, not the archived one
    assert.ok(calls(m.fake, /^GET \/threads\/t\d$/).every((c) => ['metadata', 'full'].includes(c.query.format)));
    const t2 = await m.card('t2');
    assert.equal(t2.title, 'Rechnung für November');
    assert.match(t2.subtitle, /Büro Müller/);
    // Analysis: Hermes gets the thread from the plugin (HTML as text, no script, entities decoded).
    await until(async () => (await m.card('t2')).column === 'waiting');
    const a = m.hermes.calls.find(([x, p]) => x === 'analyze' && p.thread.id === 't2')[1];
    assert.equal(a.thread.messages[0].text, 'Ihre Rechnung ist da.\nGrüße & Dank');
    assert.deepEqual(m.hermes.calls.map(([x]) => x).filter((x) => !['analyze', 'classify_labels'].includes(x)), []);
    assert.equal(m.core.info('mails').state, 'ok');
    assert.deepEqual(forbidden(m.fake), []);
  });

  test('later syncs read only the history; Gmail changes show: new message → New, archived / deleted → Done (Done in mailbox)', async () => {
    const m = await setup();
    await until(async () => (await m.board()).cards.filter((c) => c.column === 'waiting').length === 3);
    await until(() => m.fake.modifies.length > 0);
    await m.sync(); // the plugin's own label changes come back once through the history
    const before = m.fake.calls.length;
    await m.sync();
    const quiet = m.fake.calls.slice(before);
    assert.deepEqual(quiet.map((c) => `${c.method} ${c.path}`).filter((x) => !x.startsWith('GET /labels')), ['GET /history']);
    assert.deepEqual(quiet[0].query.historyTypes, ['messageAdded', 'messageDeleted', 'labelAdded', 'labelRemoved']);

    m.fake.receive('t1', { id: 'm8', from: 'Alex Example <alex@example.com>', to: 'me@example.com', subject: 'Re: Lunch on Friday?', date: NOW - 10, text: 'Or Saturday?' });
    m.fake.relabel('t2', { remove: ['INBOX'] });
    m.fake.remove('t3');
    m.fake.receive('t4', { id: 'm9', from: 'kim@example.com', to: 'me@example.com', subject: 'New topic', date: NOW - 5, text: 'Hello there' });
    const mark = m.fake.calls.length;
    const r = await m.sync();
    assert.match(r.body.message, /new/);
    const fetched = calls({ calls: m.fake.calls.slice(mark) }, /^GET \/threads\//).map((c) => c.path).sort();
    assert.deepEqual(fetched, ['/threads/t1', '/threads/t2', '/threads/t3', '/threads/t4']); // only what the history named
    await until(async () => (await m.card('t4'))?.column);
    assert.equal((await m.card('t2')).column, 'done');
    assert.ok((await m.card('t2')).badges.some((b) => b.label === 'Done in mailbox'));
    assert.equal((await m.card('t3')).column, 'done');
    await until(async () => (await m.card('t1')).preview?.includes('Or Saturday'));
    assert.deepEqual(forbidden(m.fake), []);
  });

  test('a history cursor that is too old (404): a full list again', async () => {
    const m = await setup();
    await until(async () => (await m.board()).cards.filter((c) => c.column === 'waiting').length === 3);
    await until(() => m.fake.modifies.length > 0);
    await m.sync();
    m.fake.minHistoryId = m.fake.historyId + 100;
    const mark = m.fake.calls.length;
    await m.sync();
    const after = m.fake.calls.slice(mark).map((c) => `${c.method} ${c.path}`);
    assert.deepEqual(after.slice(0, 3), ['GET /history', 'GET /profile', 'GET /threads']);
    // Unchanged threads (same historyId) are not fetched again.
    assert.deepEqual(after.filter((x) => /^GET \/threads\/t/.test(x)), []);
  });

  test('429 and 503 are retried with backoff', async () => {
    const m = await setup({ connected: true });
    await until(async () => (await m.board()).cards.length === 3);
    m.fake.fail.push({ match: /^GET \/history$/, status: 429, times: 1 }, { match: /^GET \/history$/, status: 503, times: 1 });
    const mark = m.fake.calls.length;
    const r = await m.sync();
    assert.equal(r.status, 200);
    assert.equal(m.fake.calls.slice(mark).filter((c) => c.path === '/history').length, 3);
    assert.equal(m.core.info('mails').state, 'ok');
  });

  test('Hermes away: sync, archive and send keep working; analyses wait in New', async () => {
    const m = await setup({ settings: { allowSend: true } });
    m.hermes.connected = false;
    await until(async () => (await m.board()).cards.length === 3);
    assert.ok((await m.board()).cards.every((c) => c.column === 'new'));
    assert.equal(m.core.info('mails').state, 'ok');
    const r = await m.h('POST', '/api/plugins/mails/items/t3/actions/archive', { input: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(m.fake.modifies.at(-1), { threadId: 't3', add: [], remove: ['INBOX'] });
    assert.equal((await m.card('t3')).column, 'done');
  });
});

describe('Gmail connector: setup', () => {
  test('without a client id: setup with the steps; not connected: setup "Connect"', async () => {
    const a = await setup({ settings: { googleClientId: '' } });
    await until(async () => a.core.info('mails').state === 'setup' && (await a.board()).notice);
    assert.match(a.core.info('mails').message, /client ID/);
    assert.equal((await a.board()).notice.title, 'Connect your Google account');
    assert.deepEqual(a.fake.calls, []);
    const b = await setup({ connected: false });
    await until(async () => b.core.info('mails').state === 'setup' && (await b.board()).notice);
    assert.match(b.core.info('mails').message, /Connect Google/);
    assert.equal((await b.board()).notice.title, 'Google is not connected');
  });

  test('a revoked grant (invalid_grant on refresh): setup "Reconnect Google", the board says so', async () => {
    const m = await setup({ tokens: { access_token: 'stale', refresh_token: 'rt-gone', expires_at: Date.now() - 1000, account: 'me@example.com' } });
    // The token endpoint is not part of the fake Gmail: the refresh fails like Google does for a revoked grant.
    const orig = m.fake.fetch;
    m.fake.fetch = async (url, init) => (String(url).startsWith('https://oauth2.googleapis.com/token') ? new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), { status: 400, headers: { 'content-type': 'application/json' } }) : orig(url, init));
    await until(async () => m.core.info('mails').state === 'setup');
    assert.match(m.core.info('mails').message, /Reconnect Google/);
    assert.equal(m.core.info('mails').oauth.needsReconnect, true);
    assert.equal((await m.board()).notice.title, 'Reconnect Google');
  });
});

describe('Gmail connector: drafts, send, archive, labels', () => {
  test('approve: a Gmail draft in the thread, a reply (In-Reply-To, References, Re:, RFC 2047, UTF-8); approving again updates it', async () => {
    const m = await setup();
    await until(async () => (await m.card('t1'))?.column === 'waiting');
    const draft = { to: 'alex@example.com', cc: '', subject: 'Re: Lunch on Friday? – Grüße', body: 'Gerne!\nBis Freitag, Grüße' };
    const r = await m.h('POST', '/api/plugins/mails/items/t1/actions/approve', { input: { draft } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [id, d] = [...m.fake.drafts.entries()][0];
    assert.equal(d.threadId, 't1');
    const raw = m.fake.decode(d.raw);
    assert.match(raw, /^To: alex@example\.com\r\n/);
    assert.match(raw, /\r\nIn-Reply-To: <m3@mail\.example\.com>\r\n/);
    assert.match(raw, /\r\nReferences: <m1@mail\.example\.com> <m2@mail\.example\.com> <m3@mail\.example\.com>\r\n/);
    const subj = /\r\nSubject: (.+)\r\n/.exec(raw)[1];
    assert.match(subj, /^=\?UTF-8\?B\?/);
    assert.equal(gmail.decodeWords(subj), draft.subject);
    assert.match(raw, /Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64/);
    assert.equal(Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8'), 'Gerne!\r\nBis Freitag, Grüße');
    assert.equal((await m.card('t1')).column, 'waiting');
    // Again with an edit: the same Gmail draft, updated.
    await m.h('POST', '/api/plugins/mails/items/t1/actions/approve', { input: { draft: { ...draft, body: 'Gerne, 12 Uhr!' } } });
    assert.equal(m.fake.drafts.size, 1);
    assert.match(Buffer.from(m.fake.decode(m.fake.drafts.get(id).raw).split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8'), /12 Uhr/);
    assert.equal(calls(m.fake, /^PUT \/drafts\//).length, 1);
  });

  test('send: only with the setting and an approval; exactly the approved text in the thread; then Done and archived', async () => {
    const off = await setup();
    await until(async () => (await off.card('t1'))?.column === 'waiting');
    assert.equal((await off.h('POST', '/api/plugins/mails/items/t1/actions/send', { input: {} })).status, 409);

    const m = await setup({ settings: { allowSend: true } });
    await until(async () => (await m.card('t1'))?.column === 'waiting');
    const draft = { to: 'alex@example.com', cc: 'kim@example.com', subject: 'Re: Lunch on Friday?', body: 'Yes, see you at noon.' };
    const first = await m.h('POST', '/api/plugins/mails/items/t1/actions/send', { input: { draft } });
    assert.equal(first.body.needsApproval, true);
    assert.equal(m.fake.sent.length, 0);
    assert.match(first.body.approval.details, /Cc: kim@example\.com/);
    const r = await m.h('POST', '/api/plugins/mails/items/t1/actions/send', { input: { draft }, approval: first.body.approval.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(m.fake.sent.length, 1);
    const sent = m.fake.sent[0];
    assert.equal(sent.threadId, 't1');
    assert.equal(sent.via, 'message');
    const raw = m.fake.decode(sent.raw);
    assert.match(raw, /\r\nCc: kim@example\.com\r\n/);
    assert.match(raw, /\r\nIn-Reply-To: <m3@mail\.example\.com>\r\n/);
    assert.equal(Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8'), 'Yes, see you at noon.');
    const c = await m.card('t1');
    assert.equal(c.column, 'done');
    assert.ok(c.badges.some((b) => b.label === 'Sent'));
    assert.deepEqual(m.fake.modifies.at(-1), { threadId: 't1', add: [], remove: ['INBOX'] });
    // The approval is used up.
    assert.equal((await m.h('POST', '/api/plugins/mails/items/t1/actions/send', { input: { draft }, approval: first.body.approval.token })).status, 409);
    assert.equal(m.audits.length, 1);
    assert.deepEqual(forbidden(m.fake), []);
  });

  test('send after a draft: the Gmail draft is updated with the approved text and sent (no stale draft stays)', async () => {
    const m = await setup({ settings: { allowSend: true } });
    await until(async () => (await m.card('t1'))?.column === 'waiting');
    await m.h('POST', '/api/plugins/mails/items/t1/actions/approve', { input: { draft: { to: 'alex@example.com', cc: '', subject: 'Re: Lunch', body: 'First version' } } });
    const draft = { to: 'alex@example.com', cc: '', subject: 'Re: Lunch', body: 'Final version' };
    const first = await m.h('POST', '/api/plugins/mails/items/t1/actions/send', { input: { draft } });
    await m.h('POST', '/api/plugins/mails/items/t1/actions/send', { input: { draft }, approval: first.body.approval.token });
    assert.equal(m.fake.sent.length, 1);
    assert.equal(m.fake.sent[0].via, 'draft');
    assert.match(Buffer.from(m.fake.decode(m.fake.sent[0].raw).split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8'), /Final version/);
    assert.equal(m.fake.drafts.size, 0);
  });

  test('archive / back out of Done: INBOX removed and added; labels Hermes picks are set; missing ones created only when allowed', async () => {
    const m = await setup({ settings: { labelRules: 'Customers: mails from customers\nProjects: project mails', createLabels: false } });
    await until(async () => (await m.card('t1'))?.column === 'waiting');
    await until(() => m.fake.modifies.some((x) => x.add.includes('L1')));
    assert.ok(m.fake.modifies.filter((x) => x.add.includes('L1')).length >= 1);
    assert.deepEqual(m.fake.created, []);
    // Done → archived; back to Waiting → INBOX again.
    await m.h('POST', '/api/plugins/mails/items/t1/move', { to: 'done' });
    assert.deepEqual(m.fake.modifies.at(-1), { threadId: 't1', add: [], remove: ['INBOX'] });
    await m.h('POST', '/api/plugins/mails/items/t1/move', { to: 'waiting' });
    assert.deepEqual(m.fake.modifies.at(-1), { threadId: 't1', add: ['INBOX'], remove: [] });
    assert.deepEqual(forbidden(m.fake), []);
  });

  test('labels: a rule label the mailbox does not have is created when allowed', async () => {
    const m = await setup({ settings: { labelRules: 'Customers: customers', createLabels: true }, labels: [{ id: 'L2', name: 'Invoices' }] });
    await until(() => m.fake.created.length === 1, 5000);
    assert.equal(m.fake.created[0].name, 'Customers');
    await until(() => m.fake.modifies.some((x) => x.add.includes(m.fake.created[0].id)));
  });
});

describe('gmail.mjs: MIME and headers', () => {
  const part = (mimeType, text, charset = 'UTF-8', extra = {}) => ({ mimeType, headers: [{ name: 'Content-Type', value: `${mimeType}; charset="${charset}"` }], body: { size: text.length, data: Buffer.from(text, charset.toLowerCase() === 'iso-8859-1' ? 'latin1' : 'utf8').toString('base64url') }, ...extra });

  test('multipart/alternative prefers text/plain; latin-1; attachments by name and size only', () => {
    const payload = { mimeType: 'multipart/mixed', headers: [], body: { size: 0 }, parts: [
      { mimeType: 'multipart/alternative', headers: [], body: { size: 0 }, parts: [part('text/plain', 'Grüße aus Köln', 'ISO-8859-1'), part('text/html', '<p>HTML version</p>')] },
      { mimeType: 'application/pdf', filename: 'Rechnung.pdf', headers: [{ name: 'Content-Disposition', value: 'attachment; filename="Rechnung.pdf"' }], body: { size: 20480, attachmentId: 'ANGjdJ8' } },
    ] };
    const r = gmail.partsOf(payload);
    assert.equal(r.text, 'Grüße aus Köln');
    assert.deepEqual(r.attachments, [{ name: 'Rechnung.pdf', size: 20480, type: 'application/pdf' }]);
    const msg = gmail.message({ id: 'x', internalDate: '1700000000000', payload: { ...payload, headers: [{ name: 'Subject', value: 'Hi' }] } });
    assert.match(msg.text, /\[Rechnung\.pdf \(20 KB\)\]$/);
    assert.equal(msg.date, 1700000000);
  });

  test('HTML only → text with links; RFC 2047 words; base64url round trip; encodeWord only for non-ASCII', () => {
    assert.equal(gmail.htmlToText('<div>Hello<br>World</div><ul><li>one</li><li>two</li></ul><a href="https://example.com/x">the link</a>'), 'Hello\nWorld\n\n• one\n• two\nthe link (https://example.com/x)');
    assert.equal(gmail.decodeWords('=?UTF-8?Q?Gr=C3=BC=C3=9Fe?= =?UTF-8?B?IGF1cyBLw7Zsbg==?='), 'Grüße aus Köln');
    assert.equal(gmail.encodeWord('Plain ASCII'), 'Plain ASCII');
    const long = 'Ä'.repeat(80);
    assert.equal(gmail.decodeWords(gmail.encodeWord(long)), long);
    assert.ok(gmail.encodeWord(long).split(' ').every((w) => w.length <= 75));
    for (const s of ['', 'a', 'ab', 'abc', 'Grüße 🌍']) assert.equal(new TextDecoder().decode(gmail.base64ToBytes(gmail.bytesToBase64(new TextEncoder().encode(s), true))), s);
    assert.equal(gmail.decodeEntities('Tom &amp; Jerry &#39;n&#x27; &lt;3'), "Tom & Jerry 'n' <3");
  });

  test('replyHeaders skip drafts and keep the References chain; replySubject', () => {
    const msg = (id, date, refs, labels = []) => ({ internalDate: String(date), labelIds: labels, payload: { headers: [{ name: 'Message-ID', value: `<${id}@x>` }, ...(refs ? [{ name: 'References', value: refs }] : [])] } });
    const h = gmail.replyHeaders({ messages: [msg('a', 1, ''), msg('b', 2, '<a@x>'), msg('d', 3, '<a@x> <b@x>', ['DRAFT'])] });
    assert.deepEqual(h, { inReplyTo: '<b@x>', references: '<a@x> <b@x>' });
    assert.equal(gmail.replySubject('Lunch'), 'Re: Lunch');
    assert.equal(gmail.replySubject('AW: Lunch'), 'AW: Lunch');
  });
});
