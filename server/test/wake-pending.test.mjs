// Doing until nothing is pending: wake state of the bridge plugin, the column rule, parent links, and
// Hermes' own background work whose result is still on its way to the chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentColumn } from '../src/agent-column.mjs';
import { extraLinks, parentRef } from '../src/agent-links.mjs';
import { DELIVERY_GRACE_S, NOTIFY_GRACE_S, processState, subagentState, terminalState } from '../src/hermes-children.mjs';
import { entrySessionId, MAX_AGE_S, WAKE_FILE, WakeState, wakeEntries, wakePending } from '../src/wake-state.mjs';

const NOW = 1_800_000_000;
const SID = 'local-' + 'a'.repeat(64);
const doc = (sessions, updated = NOW, beat = 30) => ({ version: 1, updated_at: updated, heartbeat_seconds: beat, sessions });

test('entries: pending and injected sessions, by session id or local route key', () => {
  const m = wakeEntries(doc([
    { session_key: `agent:main:local:dm:${SID}`, session_id: '', pending: 2, since: NOW - 3, injected_at: null },
    { session_key: 'agent:main:telegram:dm:1', session_id: 's-tg', pending: 0, since: null, injected_at: NOW - 5 },
    { session_key: 'agent:main:x', session_id: '', pending: 1, since: NOW },
  ]), NOW);
  assert.deepEqual(m.get(SID), { pending: 2, since: NOW - 3, injectedAt: null });
  assert.deepEqual(m.get('s-tg'), { pending: 0, since: null, injectedAt: NOW - 5 });
  assert.equal(m.size, 2, 'an entry naming no session id is ignored');
  assert.equal(entrySessionId({ session_key: 'agent:p:local:dm:local-x' }), 'local-x');
});

test('a stale file (bridge or gateway gone) and old entries are ignored', () => {
  const s = [{ session_id: SID, pending: 1, since: NOW - 10 }];
  assert.equal(wakeEntries(doc(s, NOW - 91), NOW).size, 0);
  assert.equal(wakeEntries(doc(s, NOW - 89), NOW).size, 1);
  assert.equal(wakeEntries(doc([{ session_id: SID, pending: 0, injected_at: NOW - MAX_AGE_S - 1 }]), NOW).size, 0);
  assert.equal(wakeEntries(doc([{ session_id: SID, pending: 1, since: NOW - MAX_AGE_S - 1 }]), NOW).size, 0);
  assert.equal(wakeEntries({ version: 2, sessions: s, updated_at: NOW }, NOW).size, 0);
  assert.equal(wakeEntries(null, NOW).size, 0);
});

test('pending until the follow-up turn wrote something', () => {
  assert.equal(wakePending({ pending: 1, injectedAt: null }, NOW), true);
  assert.equal(wakePending({ pending: 0, injectedAt: NOW - 2 }, NOW - 10), true);
  assert.equal(wakePending({ pending: 0, injectedAt: NOW - 2 }, NOW), false);
  assert.equal(wakePending(undefined, 0), false);
});

test('WakeState reads the main home and profiles, merges per root, re-reads only changed files', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-'));
  const write = (rel, d) => { const f = path.join(home, rel, WAKE_FILE); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d)); };
  write('', doc([{ session_id: 'child-1', pending: 1, since: NOW }]));
  write('profiles/ops', doc([{ session_id: 'root-1', pending: 0, injected_at: NOW - 1 }]));
  let reads = 0;
  const ws = new WakeState({ hermesHome: home, now: () => NOW, readFile: (...a) => { reads++; return fs.readFileSync(...a); } });
  const m = ws.byRoot((id) => (id === 'child-1' ? 'root-1' : id));
  assert.deepEqual(m.get('root-1'), { pending: 1, since: NOW, injectedAt: NOW - 1 });
  ws.byRoot();
  assert.equal(reads, 2);
  fs.writeFileSync(path.join(home, 'profiles/ops', WAKE_FILE), '{broken');
  assert.equal(ws.byRoot().size, 1);
  assert.equal(new WakeState({ hermesHome: path.join(home, 'missing') }).byRoot().size, 0);
});

const t = (k, v = {}) => `${k}${v.title ? `:${v.title}` : ''}`;
const base = { autoColumn: 'waiting', column: 'waiting', overridden: false, pending: 0, system: false, agents: [], t };

test('column: a wake on its way keeps the chat in Doing, with no note of its own', () => {
  assert.deepEqual(agentColumn({ ...base, wake: true }), { column: 'doing', note: '' });
  assert.deepEqual(agentColumn({ ...base, wake: false }), { column: 'waiting', note: '' });
  assert.deepEqual(agentColumn({ ...base, agents: [{ id: 'a', state: 'finished', rel: 'created', title: 'A' }], wake: true }), { column: 'doing', note: '' });
});

test('column: the chat\'s own permission or question still wins; a manual column wins; an agent\'s permission goes to Hermes first', () => {
  assert.equal(agentColumn({ ...base, pending: 1, wake: true }).column, 'waiting');
  assert.equal(agentColumn({ ...base, column: 'done', overridden: true, wake: true }).column, 'done');
  const blocked = [{ id: 'a', state: 'needs-attention', rel: 'created', title: 'A' }];
  assert.deepEqual(agentColumn({ ...base, agents: blocked, wake: true }), { column: 'doing', note: 'paseoBlocked:A' });
  assert.equal(agentColumn({ ...base, agents: blocked }).column, 'waiting');
});

const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';
const C = 'cccccccc-3333-4333-8333-333333333333';
const agents = (obj) => new Map(Object.entries(obj).map(([id, labels]) => [id, { id, labels }]));
const plain = (r) => Object.fromEntries([...r.bySession].map(([sid, m]) => [sid, Object.fromEntries(m)]));

test('links: an agent of an agent is on its parent\'s card, recursively (parent_agent or paseo.parent-agent-id)', () => {
  const direct = (id) => (id === A ? [{ sessionId: 's1', rel: 'created' }] : []);
  const r = extraLinks({ agents: agents({ [A]: {}, [B]: { parent_agent: A }, [C]: { 'paseo.parent-agent-id': 'bbbbbbbb' } }), direct });
  assert.deepEqual(plain(r), {
    s1: { [B]: { rel: 'created', via: 'parent', successorOf: null }, [C]: { rel: 'created', via: 'parent', successorOf: null } },
  });
  assert.equal(r.parents.get(C), B);
});

test('links: a parent\'s label link and its own predecessor chain are inherited; own labels win; cycles end', () => {
  const r = extraLinks({ agents: agents({ [A]: { origin_ref: 's2' }, [B]: { predecessor: A }, [C]: { parent_agent: B, origin_ref: 's3' } }), direct: () => [] });
  const p = plain(r);
  assert.deepEqual(p.s2[C], { rel: 'created', via: 'parent', successorOf: null });
  assert.deepEqual(p.s3[C], { rel: 'created', via: 'label', successorOf: null });
  const loop = extraLinks({ agents: agents({ [A]: { parent_agent: B }, [B]: { parent_agent: A, origin_ref: 's9' } }), direct: () => [] });
  assert.deepEqual(Object.keys(plain(loop).s9).sort(), [A, B]);
});

test('links: a parent not loaded yet is reported missing', () => {
  const r = extraLinks({ agents: agents({ [B]: { parent_agent: A } }), direct: () => [], knownIds: [A] });
  assert.equal(r.missing.has(A), true);
  assert.equal(parentRef({ parent_agent: 'nope' }), null);
});

test('children: a notify process that is gone stays running until its notice lands, for a while', () => {
  const call = { kind: 'process', pid: 42, ts: NOW - 60, resultTs: NOW - 59, background: true, notify: true };
  assert.equal(processState({ call, pidAlive: false, goneFor: 3, now: NOW }), 'running');
  assert.equal(processState({ call, pidAlive: false, goneFor: NOTIFY_GRACE_S + 1, now: NOW }), 'unknown');
  assert.equal(processState({ call: { ...call, notify: false }, pidAlive: false, goneFor: 3, now: NOW }), 'unknown');
  assert.equal(processState({ call: { ...call, exitCode: 0 }, pidAlive: false, goneFor: 3, now: NOW }), 'finished');
  const run = { kind: 'terminal', pid: 43, ts: NOW - 60, resultTs: NOW - 59, background: true, notify: true };
  assert.equal(terminalState({ call: run, session: { ended_at: NOW - 1 }, pidAlive: false, goneFor: 3, now: NOW }), 'running');
  assert.equal(terminalState({ call: run, session: { ended_at: NOW - 1 }, pidAlive: false, goneFor: NOTIFY_GRACE_S, now: NOW }), 'finished');
});

test('children: a background delegation whose result is not delivered yet is still running', () => {
  const bg = { background: true, ts: NOW - 600, resultTs: NOW - 599 };
  const ended = [{ started_at: NOW - 590, ended_at: NOW - 5, end_reason: 'agent_close' }];
  assert.equal(subagentState({ call: bg, segments: ended, delegation: { state: 'completed', delivery_state: 'pending', completed_at: NOW - 5 }, now: NOW }), 'running');
  assert.equal(subagentState({ call: bg, segments: ended, delegation: { state: 'completed', delivery_state: 'delivered', completed_at: NOW - 5 }, now: NOW }), 'finished');
  assert.equal(subagentState({ call: bg, segments: ended, delegation: { state: 'completed', delivery_state: 'pending', completed_at: NOW - DELIVERY_GRACE_S - 1 }, now: NOW }), 'finished');
  assert.equal(subagentState({ call: bg, segments: ended, delegation: { state: 'error', delivery_state: 'dropped', completed_at: NOW - 5 }, now: NOW }), 'finished');
});
