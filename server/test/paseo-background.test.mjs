// Paseo agents that are idle but still run background tasks (subagents, shells, monitors): state
// 'background' from paseo-mcp's backgroundTasks (or the daemon's backgroundWork), and a changed count
// is a change of the agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Paseo, backgroundCount } from '../src/paseo.mjs';
import { fromSummary } from '../src/paseo-mcp-source.mjs';

const summary = (over = {}) => ({
  id: 'a1', title: 'Fix', status: 'idle', needsAttention: false, attentionReason: null, pendingPermissions: [],
  labels: {}, updatedAt: '2026-12-01T12:00:00Z', archivedAt: null, ...over,
});
const tasks = (n) => ({
  count: n,
  known: true,
  tasks: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, kind: i ? 'shell' : 'agent', description: `task ${i}`, startedAt: '2026-12-01T11:59:00Z', lastSeenAt: '2026-12-01T12:00:00Z' })),
});

function viewOf(...summaries) {
  const p = new Paseo({ source: 'mcp' });
  const changed = [];
  p.on('agent', (id) => changed.push(id));
  for (const s of summaries) p.applyActive([fromSummary(s)]);
  return { p, changed, view: p.view('a1') };
}

test('fromSummary keeps paseo-mcp backgroundTasks; older paseo-mcp sends none', () => {
  assert.deepEqual(fromSummary(summary({ backgroundTasks: tasks(1) })).backgroundTasks, tasks(1));
  assert.equal(fromSummary(summary()).backgroundTasks, null);
});

test('idle with background tasks is "background", with the count and the task list', () => {
  const { view } = viewOf(summary({ backgroundTasks: tasks(2) }));
  assert.equal(view.state, 'background');
  assert.equal(view.backgroundTasks, 2);
  assert.deepEqual(view.backgroundTaskList.map((t) => t.kind), ['agent', 'shell']);
  assert.equal(view.status, 'idle', "Paseo's own status is kept");
  // Finished-but-unread with tasks left is not finished yet.
  assert.equal(viewOf(summary({ needsAttention: true, attentionReason: 'finished', backgroundTasks: tasks(1) })).view.state, 'background');
});

test('in a turn, blocked, closed or archived win over background tasks; none left is idle', () => {
  assert.equal(viewOf(summary({ status: 'running', backgroundTasks: tasks(1) })).view.state, 'running');
  assert.equal(viewOf(summary({ pendingPermissions: [{ requestId: 'r', kind: 'tool', name: 'Bash' }], needsAttention: true, attentionReason: 'permission', backgroundTasks: tasks(1) })).view.state, 'needs-attention');
  assert.equal(viewOf(summary({ archivedAt: '2026-12-01T12:00:00Z', backgroundTasks: tasks(1) })).view.state, 'archived');
  assert.equal(viewOf(summary({ status: 'closed', backgroundTasks: tasks(1) })).view.backgroundTasks, 0);
  assert.equal(viewOf(summary({ backgroundTasks: tasks(0) })).view.state, 'idle');
  assert.equal(viewOf(summary({ backgroundTasks: { count: 0, tasks: [], known: false } })).view.state, 'idle');
  // An earlier error does not hide that the agent keeps working.
  assert.equal(viewOf(summary({ lastError: 'boom', backgroundTasks: tasks(1) })).view.state, 'background');
  assert.equal(viewOf(summary({ lastError: 'boom' })).view.state, 'error');
});

test('a changed background count alone is a change of the agent', () => {
  const { changed } = viewOf(summary({ backgroundTasks: tasks(1) }), summary({ backgroundTasks: tasks(1) }), summary({ backgroundTasks: tasks(0) }));
  assert.deepEqual(changed, ['a1', 'a1'], 'first sight and the drop to 0, not the unchanged repeat');
});

test('daemon mode: the snapshot\'s backgroundWork counts (shells and monitors)', () => {
  assert.equal(backgroundCount({ backgroundWork: { count: 2 } }), 2);
  assert.equal(backgroundCount({ backgroundWork: { count: 3, runningCount: 1 } }), 1, 'heartbeats are not running work');
  assert.equal(backgroundCount({ backgroundTasks: { count: 4 }, backgroundWork: { count: 1 } }), 4, "paseo-mcp's count wins");
  assert.equal(backgroundCount({}), 0);
  const p = new Paseo({ source: 'daemon' });
  p.agents.set('d1', { id: 'd1', status: 'idle', backgroundWork: { count: 1 }, labels: {}, pendingPermissions: [] });
  assert.equal(p.view('d1').state, 'background');
});
