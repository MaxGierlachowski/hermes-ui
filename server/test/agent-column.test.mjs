import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentColumn, agentsBusy, isBusyState, sortAgents } from '../src/agent-column.mjs';

const t = (k, v = {}) => `${k}:${v.n ?? ''}${v.titles ? `:${v.titles}` : ''}${v.title ? `:${v.title}` : ''}`;
const base = { autoColumn: 'waiting', column: 'waiting', overridden: false, pending: 0, system: false, t };
const hermes = (state, title = 'Audit') => ({ id: `hermes:default:${title}`, provider: 'hermes', state, rel: 'created', archived: false, title });
const paseo = (state, title = 'Fix') => ({ id: title, state, rel: 'created', archived: false, title });

test('a running Hermes subagent keeps the chat in Doing after Hermes\' turn ended', () => {
  assert.deepEqual(agentColumn({ ...base, agents: [hermes('running'), hermes('finished', 'Old')] }), { column: 'doing', note: 'agentsRunningList:1:Audit' });
});

test('finished, failed or unknown children leave the chat in Waiting', () => {
  for (const state of ['finished', 'error', 'unknown']) assert.deepEqual(agentColumn({ ...base, agents: [hermes(state)] }), { column: 'waiting', note: '' });
});

test('Paseo-only wording is unchanged; mixed lists say "agents"', () => {
  assert.equal(agentColumn({ ...base, agents: [paseo('running')] }).note, 'paseoRunningList:1:Fix');
  assert.equal(agentColumn({ ...base, agents: [paseo('running'), hermes('running')] }).note, 'agentsRunningList:2:Fix, Audit');
});

test('Hermes still working: stays Doing, note counts the children', () => {
  assert.deepEqual(agentColumn({ ...base, autoColumn: 'doing', column: 'doing', agents: [hermes('running')] }), { column: 'doing', note: 'agentsRunning:1' });
});

test('a manual column wins; open prompts, system chats and Done are left alone', () => {
  assert.equal(agentColumn({ ...base, column: 'done', overridden: true, agents: [hermes('running')] }).column, 'done');
  assert.deepEqual(agentColumn({ ...base, pending: 1, agents: [hermes('running')] }), { column: 'waiting', note: '' });
  assert.deepEqual(agentColumn({ ...base, system: true, agents: [hermes('running')] }), { column: 'waiting', note: '' });
  assert.deepEqual(agentColumn({ ...base, autoColumn: 'done', column: 'done', agents: [hermes('running')] }), { column: 'done', note: '' });
});

test('watched or archived agents do not keep a chat busy', () => {
  assert.equal(agentColumn({ ...base, agents: [{ ...paseo('running'), rel: 'watches' }, { ...paseo('running'), archived: true }] }).column, 'waiting');
  assert.equal(agentsBusy([{ ...paseo('running'), rel: 'watches' }]), false);
  assert.equal(agentsBusy([hermes('running')]), true);
  assert.equal(agentsBusy([paseo('needs-attention')]), true);
});

test('order: blocked, running, failed, finished', () => {
  assert.deepEqual(sortAgents([hermes('finished', 'a'), hermes('error', 'b'), paseo('needs-attention', 'c'), hermes('running', 'd')]).map((a) => a.title), ['c', 'd', 'b', 'a']);
});

test('a running background process keeps the chat in Doing; with other agents the note says "agents"', () => {
  const proc = (state, title = 'npm run build') => ({ ...hermes(state, title), kind: 'process' });
  assert.deepEqual(agentColumn({ ...base, agents: [proc('running'), proc('finished', 'old')] }), { column: 'doing', note: 'procsRunningList:1:npm run build' });
  assert.deepEqual(agentColumn({ ...base, agents: [proc('unknown')] }), { column: 'waiting', note: '' });
  assert.equal(agentColumn({ ...base, agents: [proc('running'), paseo('running')] }).note, 'agentsRunningList:2:npm run build, Fix');
  assert.equal(agentColumn({ ...base, autoColumn: 'doing', column: 'doing', agents: [proc('running')] }).note, 'procsRunning:1');
});

test('a Paseo agent the chat steers through the CLI keeps it in Doing like one steered through MCP', () => {
  assert.deepEqual(agentColumn({ ...base, agents: [{ ...paseo('running'), rel: 'steers' }] }), { column: 'doing', note: 'paseoRunningList:1:Fix' });
});

test('a Paseo agent whose turn ended but whose background tasks run keeps the chat in Doing', () => {
  const bg = (n, title = 'Fix') => ({ ...paseo('background', title), backgroundTasks: n });
  assert.deepEqual(agentColumn({ ...base, agents: [bg(2)] }), { column: 'doing', note: 'bgTasksRunningList:2:Fix' });
  assert.deepEqual(agentColumn({ ...base, agents: [bg(1)] }), { column: 'doing', note: 'bgTaskRunningList:1:Fix' });
  // Tasks of several agents add up; Hermes itself still working gives the short form.
  assert.equal(agentColumn({ ...base, agents: [bg(1), bg(2, 'Docs')] }).note, 'bgTasksRunningList:3:Fix, Docs');
  assert.deepEqual(agentColumn({ ...base, autoColumn: 'doing', column: 'doing', agents: [bg(2)] }), { column: 'doing', note: 'bgTasksRunning:2' });
  // Mixed with an agent in its turn: counted as agents, like before.
  assert.equal(agentColumn({ ...base, agents: [bg(2), paseo('running', 'Build')] }).note, 'paseoRunningList:2:Fix, Build');
  // Blocked still wins; watched or archived agents in the background do not count; a manual column wins.
  assert.equal(agentColumn({ ...base, agents: [bg(2), paseo('needs-attention', 'Ask')] }).note, 'paseoBlocked::Ask');
  assert.deepEqual(agentColumn({ ...base, agents: [{ ...bg(2), rel: 'watches' }] }), { column: 'waiting', note: '' });
  assert.equal(agentColumn({ ...base, column: 'done', overridden: true, agents: [bg(2)] }).column, 'done');
  assert.equal(agentsBusy([bg(1)]), true);
  assert.equal(agentsBusy([{ ...bg(1), archived: true }]), false);
  assert.equal(isBusyState('background'), true);
  assert.equal(isBusyState('finished'), false);
});

test('order: background after running, before failed', () => {
  assert.deepEqual(sortAgents([paseo('error', 'e'), paseo('background', 'b'), paseo('running', 'r')]).map((a) => a.title), ['r', 'b', 'e']);
});
