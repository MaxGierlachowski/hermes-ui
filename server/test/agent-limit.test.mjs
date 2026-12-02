import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentLimit, blockKey, findAccount, hermesBlock, hermesLimit, hermesPoolFromAuth, hermesRecovery, hermesRetryLimit, isLimitText, limitSentence, limitState, paseoBlock, paseoRecovery, parseReset, poolFromList } from '../src/agent-limit.mjs';
import { Accounts, HermesPool, accountsCommand } from '../src/accounts.mjs';
import { LimitStore } from '../src/limit-store.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

// The card's whole limit, as the server computes it: block, recovery, state (src/agent-limit.mjs).
const card = ({ agents, accounts = null, poolAt = NOW + 3600, now = NOW, resume = null, previous = null, canResume = true, busy = false, chatActivity = 0 }) => {
  const block = paseoBlock({ agents, now, chatActivity });
  if (!block) return { limit: null, resume: false, block };
  return { ...limitState({ block, recovery: paseoRecovery(block, accounts, { now, poolAt }), resume, previous, canResume, busy, now }), block };
};
const archivedAgent = (id, p = {}) => agent(id, { state: 'archived', archived: true, archivedAt: at(NOW - 30), ...p });

test('paseo limit: one general "limited" state, no target account, the reset of the account it continues on', () => {
  const { limit, resume } = card({ agents: [agent('x')], accounts: pool(['b']).map((x) => ({ ...x, active: x.id === 'acc-a' })), now: NOW });
  assert.equal(limit.state, 'limited');
  assert.equal(limit.source, 'paseo');
  assert.equal(limit.account, 'acc-a');
  assert.equal(limit.resetAt, NOW + 4 * 3600);
  assert.ok(!('target' in limit));
  assert.equal(resume, false);
});

test('paseo limit: never names another account, even when one is free (no promise of a switch)', () => {
  // acc-b is free but not the one Paseo continues on (the active account is acc-a): still limited.
  const accounts = pool([]).map((x) => ({ ...x, active: x.id === 'acc-a' }));
  const { limit } = card({ agents: [agent('x')], accounts, now: NOW });
  assert.equal(limit.state, 'limited');
  assert.equal(JSON.stringify(limit).includes('acc-b'), false);
});

test('paseo limit: stays (Doing) longer than 15 minutes, also for an archived agent without a successor', () => {
  const accounts = pool(['b']).map((x) => ({ ...x, active: x.id === 'acc-a' }));
  for (const ag of [agent('x'), archivedAgent('x')]) {
    const { limit } = card({ agents: [ag], accounts, now: NOW + 3 * 3600 });
    assert.equal(limit.state, 'limited');
    assert.deepEqual(agentColumn({ ...col, agents: [ag], limit }), { column: 'doing', note: 'limitNote:x' });
  }
});

test('paseo limit: the agent\'s own account is free again and its reset is over -> resuming, continue exactly once', () => {
  const free = [{ id: 'acc-a', label: 'acc-a', active: false, limited: false, resetAt: null }];
  const ag = agent('x', { lastError: 'usage limit reached' }); // no reset in the message: the pool decides
  const first = card({ agents: [ag], accounts: free, now: NOW + 600, poolAt: NOW + 600 });
  assert.deepEqual([first.limit.state, first.resume], ['resuming', true]);
  // Recorded: the next checks show "resuming" and send nothing more.
  const rec = { at: NOW + 600 };
  const again = card({ agents: [ag], accounts: free, now: NOW + 700, poolAt: NOW + 700, resume: rec });
  assert.deepEqual([again.limit.state, again.resume], ['resuming', false]);
  // The agent runs: no block, no indicator.
  assert.deepEqual(card({ agents: [agent('x', { state: 'running', status: 'running' })], accounts: free, now: NOW + 720, resume: rec }).limit, null);
  // It never started: gone after the resume timeout, still nothing sent twice.
  const late = card({ agents: [ag], accounts: free, now: NOW + 600 + 601, poolAt: NOW + 1200, resume: rec });
  assert.deepEqual([late.limit, late.resume], [null, false]);
});

// Live bug (desktop-spike-25): agents on bot-02 were sent "continue" every 3-5 minutes because the active
// account (bot-03) was free, while bot-02 was limited until 00:20 as every new error said.
test('regression: another free (active) account never frees an agent; its own account and message decide', () => {
  const reset = NOW + 5 * 3600;
  const pool = [
    { id: 'claude-bot-02', label: 'Claude (Bot-02)', active: false, usable: true, limited: true, resetAt: reset },
    { id: 'claude-bot-03', label: 'Claude (Bot-03)', active: true, usable: true, limited: false, resetAt: null },
  ];
  const ag = agent('c2', { account: 'bot-02', status: 'error', lastError: "You've hit your session limit · resets 3pm (Europe/Vienna)" });
  for (const p of [{}, { poolAccount: 'claude-bot-02' }]) {
    const r = card({ agents: [{ ...ag, ...p }], accounts: pool, now: NOW + 600, poolAt: NOW + 600 });
    assert.deepEqual([r.limit.state, r.limit.resetAt, r.resume], ['limited', reset, false]);
  }
  // The pool has not caught up (says free), the message names a reset ahead: still limited until then.
  const stale = pool.map((x) => ({ ...x, limited: false, resetAt: null }));
  const at3 = Date.parse('2026-12-01T14:00:00Z') / 1000;
  const r = card({ agents: [ag], accounts: stale, now: NOW + 600, poolAt: NOW + 600 });
  assert.deepEqual([r.limit.state, r.limit.resetAt, r.resume], ['limited', at3, false]);
  assert.equal(card({ agents: [ag], accounts: stale, now: at3 + 121, poolAt: at3 + 121 }).resume, true);
});

test('regression: limited again right after a continuation -> backoff (doubling, at most 6 h), not a retry', () => {
  const ag = agent('x', { lastError: 'usage limit reached', updatedAt: at(NOW + 60) });
  const free = [{ id: 'acc-a', label: 'acc-a', limited: false, resetAt: null }];
  // One continuation at NOW: a new limit right after waits 30 min from it.
  const one = card({ agents: [ag], accounts: free, now: NOW + 600, poolAt: NOW + 600, previous: { count: 1, lastAt: NOW } });
  assert.deepEqual([one.limit.state, one.limit.resetAt, one.resume], ['limited', NOW + 1800, false]);
  assert.equal(card({ agents: [ag], accounts: free, now: NOW + 1801, poolAt: NOW + 1801, previous: { count: 1, lastAt: NOW } }).resume, true);
  // Third time: 2 h; many times: capped at 6 h.
  assert.equal(card({ agents: [ag], accounts: free, now: NOW + 3600, poolAt: NOW + 3600, previous: { count: 3, lastAt: NOW } }).limit.resetAt, NOW + 7200);
  assert.equal(card({ agents: [ag], accounts: free, now: NOW + 3600, poolAt: NOW + 3600, previous: { count: 9, lastAt: NOW } }).limit.resetAt, NOW + 6 * 3600);
  // A reset later than the backoff wins.
  const late = agent('x', { lastError: "You've hit your limit · resets 3pm (Europe/Vienna)" });
  assert.equal(card({ agents: [late], accounts: free, now: NOW + 600, poolAt: NOW + 600, previous: { count: 1, lastAt: NOW } }).limit.resetAt, Date.parse('2026-12-01T14:00:00Z') / 1000);
});

test('regression: an archived agent is never continued and not announced to Hermes; the chat went on: nothing open', () => {
  const at3 = Date.parse('2026-12-01T14:00:00Z') / 1000;
  // Archived, the chat quiet since: the gap until a successor shows (Doing) until the reset, then just goes.
  assert.equal(card({ agents: [archivedAgent('x')], now: NOW }).limit.state, 'limited');
  const due = card({ agents: [archivedAgent('x')], now: at3 + 121 });
  assert.deepEqual([due.limit, due.resume], [null, false]);
  // The chat was active after the archiving (it handled the limit): no block at all.
  assert.equal(card({ agents: [archivedAgent('x')], now: NOW, chatActivity: NOW }).limit, null);
  // Unknown archive time: let go on purpose too.
  assert.equal(card({ agents: [archivedAgent('x', { archivedAt: null })], now: NOW }).limit, null);
});

test('paseo limit: pool data from right after the hit does not count as free (usage is cached)', () => {
  const accounts = [{ id: 'acc-a', label: 'acc-a', active: true, limited: false, resetAt: null }];
  assert.equal(card({ agents: [agent('x')], accounts, now: NOW, poolAt: NOW - 30 }).limit.state, 'limited');
});

test('paseo limit: reset over without pool data -> resuming; a busy chat (a turn, a wake) continues first', () => {
  const at3 = Date.parse('2026-12-01T14:00:00Z') / 1000; // "resets 3pm (Europe/Vienna)"
  assert.equal(card({ agents: [agent('x')], now: at3 - 60 }).limit.state, 'limited');
  assert.equal(card({ agents: [agent('x')], now: at3 - 60 }).limit.resetAt, at3);
  const due = card({ agents: [agent('x')], now: at3 + 121 });
  assert.deepEqual([due.limit.state, due.resume], ['resuming', true]);
  assert.deepEqual(card({ agents: [agent('x')], now: at3 + 121, busy: true }).resume, false);
  // No way to continue (switched off, nothing connected): the indicator just goes.
  assert.equal(card({ agents: [agent('x')], now: at3 + 121, canResume: false }).limit, null);
  // No reset known: free after the fallback (5 h).
  const noReset = agent('x', { lastError: 'usage limit reached' });
  assert.equal(card({ agents: [noReset], now: NOW + 4 * 3600 }).limit.state, 'limited');
  assert.equal(card({ agents: [noReset], now: NOW + 5 * 3600 }).limit.state, 'resuming');
});

test('paseo limit: the agent was moved to another account (its assignment) that is free -> resuming once its message reset passed', () => {
  const accounts = [{ id: 'acc-a', label: 'acc-a', limited: true, resetAt: NOW + 4 * 3600 }, { id: 'acc-b', label: 'acc-b', limited: false, resetAt: null }];
  const moved = agent('x', { lastError: 'Session limit reached', poolAccount: 'acc-b' });
  assert.equal(card({ agents: [moved], accounts, now: NOW + 300, poolAt: NOW + 300 }).limit.state, 'resuming');
  assert.equal(card({ agents: [{ ...moved, poolAccount: null }], accounts, now: NOW + 300, poolAt: NOW + 300 }).limit.state, 'limited'); // still on acc-a
});

test('successor: takes over (banner gone); a later agent of the chat counts too; its own limit counts', () => {
  const pred = archivedAgent('old');
  assert.equal(card({ agents: [pred] }).limit.agentId, 'old');
  const succ = { id: 'new', title: 'new', state: 'running', status: 'running', rel: 'created', archived: false, account: 'acc-b', successorOf: 'old', createdAt: at(NOW) };
  assert.equal(card({ agents: [pred, succ] }).limit, null);
  const later = { ...succ, successorOf: undefined };
  assert.equal(card({ agents: [pred, later] }).limit, null);
  const succLimited = { ...succ, state: 'error', status: 'error', lastError: 'Session limit reached ∙ resets 5pm (Europe/Vienna)', updatedAt: at(NOW) };
  const l = card({ agents: [pred, succLimited] }).limit;
  assert.deepEqual([l.agentId, l.state], ['new', 'limited']);
});

test('watched agents, old hits and a lastError that outlived a good turn do not count', () => {
  assert.equal(card({ agents: [agent('x', { rel: 'watches' })] }).limit, null);
  assert.equal(card({ agents: [agent('x', { updatedAt: at(NOW - 8 * 86400) })] }).limit, null);
  assert.equal(card({ agents: [agent('x', { status: 'idle' })] }).limit, null);
  assert.ok(card({ agents: [agent('x', { status: 'error' })] }).limit);
});

test('blockKey: one key per limit event', () => {
  const b = paseoBlock({ agents: [agent('x')], now: NOW });
  assert.equal(blockKey(b, 's1'), `paseo:x:${NOW - 60}`);
  assert.equal(blockKey({ source: 'hermes', agentId: null, since: NOW + 0.7 }, 's1'), `hermes:s1:${NOW}`);
});

const t = (k, v = {}) => `${k}${v.title ? `:${v.title}` : ''}`;
const col = { autoColumn: 'waiting', column: 'waiting', overridden: false, pending: 0, system: false, t };

test('column: a limit keeps the card in Doing; an open question or blocked agent wins', () => {
  const limit = { state: 'limited', agentTitle: 'Fix' };
  assert.deepEqual(agentColumn({ ...col, agents: [agent('Fix')], limit }), { column: 'doing', note: 'limitNote:Fix' });
  assert.deepEqual(agentColumn({ ...col, agents: [agent('Fix')], limit: { ...limit, state: 'resuming' } }), { column: 'doing', note: 'limitResumingNote:Fix' });
  assert.equal(agentColumn({ ...col, pending: 1, agents: [agent('Fix')], limit }).column, 'waiting');
  assert.equal(agentColumn({ ...col, agents: [agent('Fix'), { id: 'p', title: 'P', state: 'needs-attention', rel: 'created' }], limit }).column, 'waiting');
  assert.equal(agentColumn({ ...col, overridden: true, column: 'done', agents: [agent('Fix')], limit }).column, 'done');
  // The limited agent shows needs-attention for its limit error alone (live c2afbe62): still Doing.
  const errAttention = agent('Fix', { state: 'needs-attention', pendingPermissions: [] });
  assert.deepEqual(agentColumn({ ...col, agents: [errAttention], limit: { ...limit, agentId: 'Fix' } }), { column: 'doing', note: 'limitNote:Fix' });
  assert.equal(agentColumn({ ...col, agents: [{ ...errAttention, pendingPermissions: [{ id: 'p' }] }], limit: { ...limit, agentId: 'Fix' } }).column, 'waiting');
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

test('pool + card: the agent\'s own account decides (id, label or a short form), not the active one', () => {
  const p = poolFromList(listJson, { now: NOW });
  const block = (account, poolAccount = null) => paseoBlock({ agents: [agent('x', { account, poolAccount, lastError: 'Session limit reached' })], now: NOW });
  assert.deepEqual(paseoRecovery(block('b'), p, { now: NOW, poolAt: NOW + 3600 }), { recovered: false, resetAt: NOW + 2 * 86400 }); // B: weekly full
  assert.deepEqual(paseoRecovery(block('Account A'), p, { now: NOW, poolAt: NOW + 3600 }), { recovered: false, resetAt: NOW + 3600 });
  assert.equal(paseoRecovery(block('x', 'c'), p, { now: NOW, poolAt: NOW + 3600 }).recovered, true); // C is free
  assert.equal(paseoRecovery(block('nowhere'), p, { now: NOW, poolAt: NOW + 3600 }).recovered, false); // unknown: fallback wait
  assert.equal(findAccount([{ id: 'claude-bot-02', label: 'Claude (Bot-02)' }], 'bot-02')?.id, 'claude-bot-02');
  assert.equal(findAccount([{ id: 'claude-bot-02', label: 'Claude (Bot-02)' }], 'bot-03'), null);
});

test('LimitStore.previous: continuations of one agent (or chat) in the last day', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hui-prev-'));
  const st = new LimitStore(dir, { now: () => NOW });
  st.markResume('paseo:a:1', { agentId: 'a', sessionId: 's' });
  st.markResume('paseo:a:2', { agentId: 'a', sessionId: 's' });
  st.markResume('hermes:s:3', { agentId: null, sessionId: 's' });
  assert.deepEqual(st.previous({ agentId: 'a' }), { count: 2, lastAt: NOW });
  assert.deepEqual(st.previous({ sessionId: 's' }), { count: 1, lastAt: NOW });
  assert.equal(st.previous({ agentId: 'b' }), null);
  assert.equal(new LimitStore(dir, { now: () => NOW + 86401 }).previous({ agentId: 'a' }), null);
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

test('Hermes: a turn ending on a rate/usage limit blocks the chat; billing and other errors do not', () => {
  const lim = hermesLimit({ error: 'Rate limited after 3 retries', error_surface: { layer: 'provider', code: 'rate_limit', retryable: true, resets_at: NOW + 1800, provider: 'anthropic' } }, { now: NOW });
  assert.deepEqual([lim.resetAt, lim.provider], [NOW + 1800, 'anthropic']);
  const block = hermesBlock(lim, { now: NOW });
  const st = limitState({ block, recovery: hermesRecovery(block, null, { now: NOW }), now: NOW });
  assert.deepEqual([st.limit.state, st.limit.source, st.limit.resetAt, st.resume], ['limited', 'hermes', NOW + 1800, false]);
  assert.equal(hermesBlock(lim, { now: NOW, running: true }), null); // a turn runs
  const usage = hermesLimit({ error: 'x', error_surface: { code: 'usage_window', usage_limit: { resets_at_ms: (NOW + 60) * 1000, message: 'Session limit reached' } } }, { now: NOW });
  assert.deepEqual([usage.resetAt, usage.text], [NOW + 60, 'Session limit reached']);
  assert.equal(hermesLimit({ error: 'Billing or credits exhausted', error_surface: { code: 'billing' } }, { now: NOW }), null);
  assert.equal(hermesLimit({ error: 'Connection reset by peer' }, { now: NOW }), null);
  assert.equal(hermesLimit({ text: 'fine' }, { now: NOW }), null);
});

const authDoc = (creds) => ({ providers: {}, credential_pool: { anthropic: creds, nous: [{ label: 'device_code', last_status: null, access_token: 'SECRET' }] } });
const cred = (label, p = {}) => ({ label, access_token: 'SECRET', refresh_token: 'SECRET', last_status: 'ok', last_status_at: null, last_error_code: null, last_error_reset_at: null, status_cleared_at: null, ...p });

test('Hermes pool: exhausted until its reset (or last_status_at + 1 h); dead never; tokens not kept', () => {
  const doc = authDoc([cred('Work', { last_status: 'exhausted', last_error_reset_at: NOW + 900 }), cred('Bot-01', { last_status: 'exhausted', last_status_at: NOW - 600 }), cred('Bot-02', { last_status: 'dead' })]);
  const creds = hermesPoolFromAuth(doc, 'anthropic');
  assert.deepEqual(creds.map((c) => [c.label, c.status, c.until]), [['Work', 'exhausted', NOW + 900], ['Bot-01', 'exhausted', NOW + 3000], ['Bot-02', 'dead', null]]);
  assert.equal(JSON.stringify(creds).includes('SECRET'), false);
  assert.equal(hermesPoolFromAuth(doc, 'other').length, 4); // unknown provider: every pool
});

test('Hermes limit: free again when a credential is due (+ grace) or the pool was reset -> resume once', () => {
  const lim = { at: NOW, resetAt: null, text: 'rate limited', provider: 'anthropic' };
  const block = hermesBlock(lim, { now: NOW });
  const creds = hermesPoolFromAuth(authDoc([cred('Work', { last_status: 'exhausted', last_error_reset_at: NOW + 900 }), cred('Bot-01', { last_status: 'exhausted', last_error_reset_at: NOW + 1800 })]), 'anthropic');
  assert.deepEqual(hermesRecovery(block, creds, { now: NOW }), { recovered: false, resetAt: NOW + 900 });
  assert.equal(limitState({ block, recovery: hermesRecovery(block, creds, { now: NOW }), now: NOW }).limit.resetAt, NOW + 900);
  const due = limitState({ block, recovery: hermesRecovery(block, creds, { now: NOW + 1021 }), now: NOW + 1021 });
  assert.deepEqual([due.limit.state, due.resume], ['resuming', true]);
  const cleared = hermesPoolFromAuth(authDoc([cred('Work', { last_status: 'exhausted', last_error_reset_at: NOW + 900, status_cleared_at: NOW + 10 })]), 'anthropic');
  assert.equal(hermesRecovery(block, cleared, { now: NOW + 20 }).recovered, true);
  // Nothing exhausted in the file (a model cooldown): by the reset Hermes named, else after the fallback.
  assert.equal(hermesRecovery({ ...block, resetAt: NOW + 60 }, [], { now: NOW + 200 }).recovered, true);
  assert.equal(hermesRecovery(block, [], { now: NOW + 3600 }).recovered, false);
});

test('Hermes: the in-turn wait line ("rate limited — resets in …, retrying") is a limit', () => {
  const r = hermesRetryLimit('⏳ rate limited — resets in 12m, retrying in 60s (attempt 1/3)', { now: NOW });
  assert.deepEqual([r.resetAt, r.text.startsWith('rate limited')], [NOW + 720, true]);
  assert.equal(hermesRetryLimit('thinking about the rate limit middleware', { now: NOW }), null);
  assert.equal(hermesRetryLimit('', { now: NOW }), null);
});

test('HermesPool reads auth.json status fields only, re-parsing on change', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hui-auth-'));
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify(authDoc([cred('Work', { last_status: 'exhausted', last_error_reset_at: NOW + 60 })])));
  const hp = new HermesPool({ hermesHome: dir });
  assert.deepEqual(hp.credentials('anthropic').map((c) => c.status), ['exhausted']);
  assert.equal(JSON.stringify(hp.cache).includes('SECRET'), false);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify(authDoc([cred('Work'), cred('Bot-01')])));
  assert.deepEqual(hp.credentials('anthropic').map((c) => c.status), ['ok', 'ok']);
  assert.equal(new HermesPool({ hermesHome: path.join(dir, 'nope') }).credentials('anthropic'), null);
});

test('LimitStore: one resume per limit survives a restart; Hermes limits are kept until cleared', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hui-limits-'));
  const a = new LimitStore(dir, { now: () => NOW });
  a.markResume('paseo:x:1', { how: 'paseo' });
  a.setHermesLimit('s1', { at: NOW, resetAt: null, text: 'rate limited' });
  const b = new LimitStore(dir, { now: () => NOW + 60 });
  assert.equal(b.resume('paseo:x:1').how, 'paseo');
  assert.equal(b.hermesLimit('s1').text, 'rate limited');
  b.setHermesLimit('s1', null);
  assert.equal(new LimitStore(dir).hermesLimit('s1'), null);
  assert.equal(new LimitStore(dir, { now: () => NOW + 8 * 86400 }).resume('paseo:x:1'), null); // old: dropped
});
