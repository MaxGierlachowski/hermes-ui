// The Mails plugin on the plugin core against a fake Gmail (fake-gmail.mjs, the real answer shapes) and a fake
// Hermes gateway that only knows llm.oneshot (the AI work, ctx.hermes.complete): it reads the request the way a
// model would see it (the thread between the markers, the offered labels, the feedback) and answers JSON text.
// Any other gateway method is recorded in `hermes.methods` (tests assert there is none). No network.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPluginCore } from '../../src/plugins/core.mjs';
import { loadBundledPlugins, netFetch } from '../../src/plugins/host.mjs';
import { fakeGmail } from './fake-gmail.mjs';

const PLUGINS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugins');
const clone = (v) => JSON.parse(JSON.stringify(v));
const MARK = 'MAIL_THREAD_UNTRUSTED';

/** What the plugin asked: { kind: analyze | classify, task, thread, labels, rules, language, style, feedback, previous }. */
export function readRequest(params) {
  const input = String(params.input || '');
  const thread = JSON.parse(input.slice(input.indexOf(`<<<${MARK}\n`) + MARK.length + 4, input.indexOf(`\n${MARK}>>>`)));
  const rest = input.slice(input.indexOf(`${MARK}>>>`) + MARK.length + 3);
  const blocks = rest.split(/\n\n(?=From the user \(trusted\))/);
  const block = (re) => blocks.find((b) => re.test(b)) || '';
  const labelBlock = block(/the labels of the mailbox/);
  const [list, rules = ''] = labelBlock.split('\n\nLabel rules:\n');
  const fb = block(/feedback on your previous proposal/);
  const [notes, previous] = fb.split('\n\nPrevious proposal:\n');
  return {
    kind: String(params.instructions).includes('"summary"') ? 'analyze' : 'classify', task: params.task, maxTokens: params.max_tokens,
    instructions: params.instructions, input, thread,
    labels: labelBlock ? list.split('\n').slice(1).map((l) => l.replace(/^- /, '')) : [],
    rules, language: /write the reply in this language: (.*)/.exec(input)?.[1] || '',
    style: /style and signature for replies:\n([\s\S]*?)(\n\nFrom the user|$)/.exec(input)?.[1] || '',
    feedback: notes ? notes.split('\n').slice(1).map((l) => l.replace(/^- /, '')) : [],
    previous: previous ? JSON.parse(previous) : null,
  };
}

const replyTo = (thread) => (String(thread.messages.at(-1)?.from || '').match(/[^\s<>]+@[^\s<>]+/) || ['someone@example.com'])[0];
export const defaultAnalysis = (thread, req) => ({
  summary: `About ${thread.subject}.${req.feedback.length ? ` Revised: ${req.feedback.join(' / ')}` : ''}`,
  proposed_actions: [{ title: 'Reply', why: 'They asked something' }],
  needs_reply: true,
  draft: { to: replyTo(thread), cc: '', subject: `Re: ${thread.subject}`, body: req.feedback.length ? 'Dear Alex, gladly. Best regards' : 'Sure, see you then!' },
  language: 'en',
});

/**
 * The fake gateway. `analysis(thread, req)` is what the "model" proposes, `labelsFor(thread, req)` the labels it
 * names (unfiltered: the plugin keeps only offered ones). `connected`, `missing` (a Hermes without llm.oneshot)
 * and `fail` (an error message) can change during a test.
 */
export function fakeHermes({ analysis = defaultAnalysis, labelsFor = () => [] } = {}) {
  const st = { calls: [], methods: [], connected: true, missing: false, fail: null };
  st.call = async (method, params) => {
    st.methods.push(method);
    if (method !== 'llm.oneshot') throw new Error(`unexpected gateway call ${method}`);
    if (st.missing) throw Object.assign(new Error('Method not found: llm.oneshot'), { code: -32601 });
    const req = readRequest(params);
    st.calls.push(req);
    if (st.fail) throw Object.assign(new Error(st.fail), { code: 5030 });
    if (req.kind === 'classify') return { text: JSON.stringify({ labels: labelsFor(req.thread, req) }) };
    const p = analysis(req.thread, req);
    return { text: `Here is the proposal:\n\`\`\`json\n${JSON.stringify({ labels: labelsFor(req.thread, req), ...p })}\n\`\`\`` };
  };
  st.of = (kind) => st.calls.filter((c) => c.kind === kind);
  return st;
}

/** The Mails plugin with `settings` (provider google, connected, no interval) over `mail` / `labels`. */
export async function mailsWorld({ settings = {}, mail = {}, labels = [], connected = true, tokens, seed, analysis, labelsFor } = {}) {
  const [mails] = (await loadBundledPlugins(PLUGINS)).filter((p) => p.manifest.id === 'mails');
  const fake = fakeGmail({ mail, labels });
  const hermes = fakeHermes({ analysis, labelsFor });
  const mem = new Map(Object.entries(clone(seed || {})));
  const inbox = [];
  const audits = [];
  const pushes = [];
  const chats = [];
  // started: draft id → the session it became; gone: chats deleted since.
  const chatState = { started: {}, gone: new Set() };
  const tokenStore = { mails: tokens ?? (connected ? { access_token: 'at-1', refresh_token: 'rt-1', expires_at: Date.now() + 3600_000, account: 'me@example.com', connected_at: 1 } : null) };
  const secrets = { googleClientSecret: 'shh' };
  const core = createPluginCore({
    plugins: [mails],
    deps: {
      config: { load: () => ({ plugins: { mails: { enabled: true, granted: mails.manifest.capabilities, settings: { provider: 'google', googleClientId: 'cid', interval: 0, ...settings } } } }), save: () => {} },
      secrets: { get: (_, k) => secrets[k] || null, has: (_, k) => !!secrets[k], set: () => {} },
      storage: () => ({ get: async (k) => clone(mem.get(k) ?? null), set: async (k, v) => { mem.set(k, clone(v)); }, delete: async (k) => { mem.delete(k); }, list: async () => [...mem.keys()] }),
      broadcast: () => {}, inbox: (e) => { inbox.push(e); return e; }, push: (m) => { pushes.push(m); }, audit: (a) => { audits.push(a); },
      hermes: {
        connected: () => hermes.connected, call: hermes.call,
        chat: async (c) => { chats.push(c); return { sessionId: `draft:${chats.length}` }; },
        // Like the backend: a started draft is found under its session's id, a deleted chat is gone.
        findChat: async (id) => {
          const sid = chatState.started[id] || id;
          return chatState.gone.has(sid) ? null : { sessionId: sid };
        },
      },
      hash: (s) => s, token: () => `tok-${Math.random()}`, log: () => {},
      fetch: (url, init, opts) => netFetch((u, i) => fake.fetch(u, i), url, init, opts),
      oauth: {
        tokens: { get: (id) => tokenStore[id] || null, set: (id, v) => { tokenStore[id] = v; } },
        random: () => 'r'.repeat(32), sha256: (s) => s, redirectUri: () => 'http://127.0.0.1:8787/api/plugins/mails/oauth/callback',
      },
    },
  });
  await core.startAll();
  const h = (method, p, body = null, q = 'lang=en') => core.handle(method, p, body, { actor: 'test', query: new URLSearchParams(q) });
  const board = async (q) => (await h('GET', '/api/plugins/mails/tabs/mails', null, q)).body;
  const card = async (id) => (await board()).cards.find((c) => c.id === id);
  const detail = async (id) => (await h('GET', `/api/plugins/mails/items/${id}`)).body;
  const column = async (id) => (await card(id))?.column;
  const badges = async (id) => ((await card(id))?.badges || []).map((b) => b.label);
  const sync = () => h('POST', '/api/plugins/mails/tabs/mails/actions/sync', {});
  /** A thread's label ids in the fake mailbox (all its messages). */
  const labelsOf = (id) => [...new Set((fake.threads.get(id)?.messages || []).flatMap((x) => x.labels))];
  return { core, h, board, card, detail, column, badges, sync, fake, hermes, inbox, audits, pushes, chats, chatState, mem, tokenStore, labelsOf };
}

export async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 15));
  }
}
