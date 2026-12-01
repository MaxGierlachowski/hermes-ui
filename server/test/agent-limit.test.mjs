import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentLimit, cardLimit, hermesCardLimit, hermesLimit, isLimitText, limitSentence, parseReset, poolFromList } from '../src/agent-limit.mjs';
import { Accounts, accountsCommand } from '../src/accounts.mjs';
import { agentColumn } from '../src/agent-column.mjs';

const NOW = Date.parse('2026-12-01T10:00:00Z') / 1000; // 11:00 in Vienna/Berlin
const iso = (s) => (s == null ? null : new Date(s * 1000).toISOString());
const reset = (text, o = {}) => iso(parseReset(text, { now: NOW, ...o }));

test('limit texts: usage/session limits yes, context or token limits no', () => {
  for (const s of ['You\'ve hit your limit · resets 3pm (Europe/Vienna)', '5-hour limit reached ∙ resets 9pm', 'Weekly limit reached', 'Session limit reached',
    'Claude AI usage limit reached|1764600000', 'API Error: 429 {"type":"rate_limit_error"}', 'Too many requests', 'quota exceeded']) assert.ok(isLimitText(s), s);
  for (const s of ['', 'Prompt is too long', 'input exceeds the context window limit', 'max_tokens limit hit', 'Error: ENOENT', 'Process exited with code 1']) assert.ok(!isLimitText(s), s);
});

test('reset time: hour with IANA zone, later today or tomorrow', () => {
  assert.equal(reset('resets 3pm (Europe/Vienna)'), '2026-12-01T14:00:00.000Z');
  assert.equal(reset('resets 9am (Europe/Vienna)'), '2026-12-02T08:00:00.000Z'); // 9am already over in Vienna
  assert.equal(reset('resets 3:30pm (America/New_York)'), '2026-12-01T20:30:00.000Z');
  assert.equal(reset('resets at 15:00 (Asia/Tokyo)'), '2026-12-02T06:00:00.000Z'); // 19:00 in Tokyo now
  assert.equal(reset('resets 12am (UTC)'), '2026-12-02T00:00:00.000Z');
  assert.equal(reset('resets 12pm (UTC)'), '2026-12-01T12:00:00.000Z');
});

test('reset time: no zone in the text uses the fallback zone', () => {
  assert.equal(reset('resets 3pm', { zone: 'UTC' }), '2026-12-01T15:00:00.000Z');
  assert.equal(reset('resets 3pm', { zone: 'Europe/Berlin' }), '2026-12-01T14:00:00.000Z');
  assert.equal(reset('resets 3pm (Not/AZone)', { zone: 'UTC' }), '2026-12-01T15:00:00.000Z');
});

test('reset time: with a date, across DST and the year end', () => {
  assert.equal(reset('Weekly limit reached ∙ resets Dec 2, 9am (Europe/Berlin)'), '2026-12-02T08:00:00.000Z');
  assert.equal(reset('resets Jan 3, 9:30am (America/New_York)'), '2027-01-03T14:30:00.000Z');
  assert.equal(reset('resets Jul 1, 9am (Europe/Berlin)'), '2027-07-01T07:00:00.000Z'); // summer time: UTC+2
});

test('reset time: epoch, ISO, relative, unknown', () => {
  assert.equal(reset('Claude AI usage limit reached|1764600000'), iso(1764600000));
  assert.equal(reset('limit hit, resets 2026-12-02T09:00:00Z'), '2026-12-02T09:00:00.000Z');
  assert.equal(reset('rate limited, try again in 2h 30m'), iso(NOW + 9000));
  assert.equal(reset('resets in 45 minutes'), iso(NOW + 2700));
  for (const s of ['usage limit reached', 'resets soon', 'resets 3', 'resets 13pm', 'resets 25:00', '']) assert.equal(reset(s), null, s);
});

test('limitSentence keeps only the sentence naming the limit', () => {
  assert.equal(limitSentence('Working on the task. You\'ve hit your limit · resets 3pm (Europe/Vienna). Other text.'), 'You\'ve hit your limit · resets 3pm (Europe/Vienna).');
});

const at = (s) => new Date(s * 1000).toISOString();
const agent = (id, p = {}) => ({ id, title: id, state: 'error', rel: 'created', archived: false, account: 'acc-a', lastError: 'You\'ve hit your limit · resets 3pm (Europe/Vienna)', updatedAt: at(NOW - 60), ...p });
const pool = (limited) => [
  { id: 'acc-a', label: 'acc-a', limited: true, resetAt: NOW + 4 * 3600 },
  { id: 'acc-b', label: 'acc-b', limited: limited.includes('b'), resetAt: limited.includes('b') ? NOW + 2 * 3600 : null },
];

test('agentLimit: only stopped agents with a limit text', () => {
  assert.equal(agentLimit(agent('x'), { now: NOW }).resetAt, Date.parse('2026-12-01T14:00:00Z') / 1000);
  assert.equal(agentLimit(agent('x', { state: 'running' }), { now: NOW }), null);
  assert.equal(agentLimit(agent('x', { lastError: 'ENOENT' }), { now: NOW }), null);
  assert.ok(agentLimit(agent('x', { state: 'archived', archived: true }), { now: NOW }));
  assert.ok(agentLimit(agent('x', { lastError: null }), { now: NOW, extraText: 'Session limit reached' }));
});

test('switching: another account is free; target named', () => {
  const l = cardLimit({ agents: [agent('x')], accounts: pool([]), now: NOW });
  assert.equal(l.state, 'switching');
  assert.equal(l.target, 'acc-b');
  assert.equal(l.account, 'acc-a');
});

test('switching ends after the timeout (plain error then)', () => {
  assert.equal(cardLimit({ agents: [agent('x')], accounts: pool([]), now: NOW + 16 * 60 }), null);
  assert.ok(cardLimit({ agents: [agent('x')], accounts: pool([]), now: NOW + 5 * 60, opts: { switchTimeout: 600 } }));
  assert.equal(cardLimit({ agents: [agent('x')], accounts: pool([]), now: NOW + 11 * 60, opts: { switchTimeout: 600 } }), null);
});

test('waiting: every account limited; next free is the earliest reset, until reset + grace', () => {
  const l = cardLimit({ agents: [agent('x')], accounts: pool(['b']), now: NOW });
  assert.equal(l.state, 'waiting');
  assert.equal(l.resetAt, NOW + 2 * 3600);
  assert.equal(l.until, NOW + 2 * 3600 + 600);
  assert.equal(cardLimit({ agents: [agent('x')], accounts: pool(['b']), now: NOW + 2 * 3600 + 601 }), null);
});

test('no account data: switching first, then waiting for the reset the message names', () => {
  const sw = cardLimit({ agents: [agent('x')], accounts: null, now: NOW });
  assert.equal(sw.state, 'switching');
  assert.equal(sw.target, null);
  const w = cardLimit({ agents: [agent('x')], accounts: null, now: NOW + 20 * 60 });
  assert.equal(w.state, 'waiting');
  assert.equal(iso(w.resetAt), '2026-12-01T14:00:00.000Z');
  assert.equal(cardLimit({ agents: [agent('x', { lastError: 'usage limit reached' })], accounts: null, now: NOW + 20 * 60 }), null);
});

test('successor: an archived limited predecessor counts until its successor exists', () => {
  const pred = agent('old', { state: 'archived', archived: true });
  assert.equal(cardLimit({ agents: [pred], accounts: pool([]), now: NOW }).agentId, 'old');
  const succ = { id: 'new', title: 'new', state: 'running', rel: 'created', archived: false, account: 'acc-b', successorOf: 'old' };
  assert.equal(cardLimit({ agents: [pred, succ], accounts: pool([]), now: NOW }), null);
  // The successor hits a limit too: its own limit counts.
  const succLimited = { ...succ, state: 'error', lastError: 'Session limit reached ∙ resets 5pm (Europe/Vienna)', updatedAt: at(NOW) };
  const l = cardLimit({ agents: [pred, succLimited], accounts: pool(['b']), now: NOW });
  assert.equal(l.agentId, 'new');
  assert.equal(l.state, 'waiting');
});

test('watched agents and old hits do not count', () => {
  assert.equal(cardLimit({ agents: [agent('x', { rel: 'watches' })], accounts: pool([]), now: NOW }), null);
  assert.equal(cardLimit({ agents: [agent('x', { updatedAt: at(NOW - 8 * 86400) })], accounts: pool(['b']), now: NOW }), null);
});

const t = (k, v = {}) => `${k}${v.title ? `:${v.title}` : ''}`;
const col = { autoColumn: 'waiting', column: 'waiting', overridden: false, pending: 0, system: false, t };

test('column: a limit keeps the card in Doing; an open question or blocked agent wins', () => {
  const limit = { state: 'switching', agentTitle: 'Fix' };
  assert.deepEqual(agentColumn({ ...col, agents: [agent('Fix')], limit }), { column: 'doing', note: 'limitSwitchingNote:Fix' });
  assert.deepEqual(agentColumn({ ...col, agents: [agent('Fix')], limit: { ...limit, state: 'waiting' } }), { column: 'doing', note: 'limitWaitingNote:Fix' });
  assert.equal(agentColumn({ ...col, pending: 1, agents: [agent('Fix')], limit }).column, 'waiting');
  assert.equal(agentColumn({ ...col, agents: [agent('Fix'), { id: 'p', title: 'P', state: 'needs-attention', rel: 'created' }], limit }).column, 'waiting');
  assert.equal(agentColumn({ ...col, overridden: true, column: 'done', agents: [agent('Fix')], limit }).column, 'done');
});

const win = (id, usedPct, resetsAt) => ({ id, label: id, shortLabel: null, usedPct, resetsAt: resetsAt == null ? null : at(resetsAt) });
const listJson = {
  activeId: 'a', providers: ['claude'],
  accounts: [
    { id: 'a', label: 'Account A', active: true, usage: { status: 'available', windows: [win('five_hour', 100, NOW + 3600), win('weekly', 40, NOW + 86400)] } },
    { id: 'b', label: 'Account B', active: false, usage: { status: 'available', windows: [win('five_hour', 100, NOW + 1800), win('weekly', 100, NOW + 2 * 86400)] } },
    { id: 'c', label: 'Account C', active: false, usage: { status: 'available', windows: [win('five_hour', 20, NOW + 600)] } },
    { id: 'd', label: 'Account D', active: false, usage: { status: 'error', windows: [] } },
    { id: 'e', label: 'Account E', active: false, usage: { status: 'available', windows: [win('five_hour', 100, NOW - 60)] } },
  ],
};

test('pool: a full window limits an account until its latest full window resets', () => {
  const p = Object.fromEntries(poolFromList(listJson, { now: NOW }).map((x) => [x.id, x]));
  assert.deepEqual([p.a.limited, p.a.resetAt], [true, NOW + 3600]);
  assert.deepEqual([p.b.limited, p.b.resetAt], [true, NOW + 2 * 86400]); // weekly is full too
  assert.equal(p.c.limited, false);
  assert.deepEqual([p.d.usable, p.d.limited], [false, false]);
  assert.equal(p.e.limited, false); // its reset already passed (usage is cached)
});

test('pool + card: switching names a free account, waiting takes the earliest reset', () => {
  const ag = agent('x', { account: 'a' });
  const pool = poolFromList(listJson, { now: NOW });
  assert.equal(cardLimit({ agents: [ag], accounts: pool, now: NOW }).target, 'Account C');
  const full = pool.filter((x) => x.id === 'a' || x.id === 'b' || x.id === 'd');
  const w = cardLimit({ agents: [ag], accounts: full, now: NOW });
  assert.equal(w.state, 'waiting');
  assert.equal(w.resetAt, NOW + 3600); // A is free again first (D cannot log in)
});

test('Accounts: runs the CLI, parses the pool, maps agents to accounts; off without a command', async () => {
  const calls = [];
  const run = (file, args, _o, cb) => { calls.push([file, ...args]); setImmediate(() => cb(null, JSON.stringify(listJson))); };
  const acc = new Accounts({ command: '/opt/pma/bin/paseo-claude-accounts.mjs', run });
  assert.equal(acc.pool(), null); // first read starts the refresh
  await new Promise((r) => acc.once('change', r));
  assert.equal(acc.pool().length, 5);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(1), ['/opt/pma/bin/paseo-claude-accounts.mjs', 'list', '--usage']);
  assert.equal(accountsCommand('off'), null);
  assert.equal(new Accounts({ command: 'off' }).pool(), null);
  const bad = new Accounts({ command: 'x', run: (_f, _a, _o, cb) => setImmediate(() => cb(new Error('no daemon'))) });
  bad.pool();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(bad.pool(), null);
});

test('Hermes: a turn ending on a rate/usage limit waits for the reset; billing and other errors do not', () => {
  const lim = hermesLimit({ error: 'Rate limited after 3 retries', error_surface: { layer: 'provider', code: 'rate_limit', retryable: true, resets_at: NOW + 1800 } }, { now: NOW });
  assert.equal(lim.resetAt, NOW + 1800);
  const card = hermesCardLimit(lim, { now: NOW });
  assert.deepEqual([card.state, card.source, card.resetAt], ['waiting', 'hermes', NOW + 1800]);
  assert.equal(hermesCardLimit(lim, { now: NOW, running: true }), null); // a new turn runs
  assert.equal(hermesCardLimit(lim, { now: NOW + 1800 + 601 }), null);
  const usage = hermesLimit({ error: 'x', error_surface: { code: 'usage_window', usage_limit: { resets_at_ms: (NOW + 60) * 1000, message: 'Session limit reached' } } }, { now: NOW });
  assert.deepEqual([usage.resetAt, usage.text], [NOW + 60, 'Session limit reached']);
  assert.equal(hermesLimit({ error: 'Billing or credits exhausted', error_surface: { code: 'billing' } }, { now: NOW }), null);
  assert.equal(hermesLimit({ error: 'Connection reset by peer' }, { now: NOW }), null);
  assert.equal(hermesLimit({ text: 'fine' }, { now: NOW }), null);
});
