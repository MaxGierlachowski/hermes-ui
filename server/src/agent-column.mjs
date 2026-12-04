// N6: Hermes' own turn is over, but agents the chat started or steers still work: the card stays in
// Doing (or Waiting while one waits for a permission). Agents are Paseo agents and Hermes' own child
// agents (delegate_task subagents, terminal `hermes chat` runs, background processes; provider 'hermes'),
// same rule for all. A Paseo agent whose turn ended but whose background tasks (subagents, shells,
// monitors) still run has the state 'background' and counts as busy too.

const ORDER = { 'needs-attention': 0, running: 1, background: 2, error: 3, finished: 4, idle: 5, closed: 6, unknown: 7, archived: 8 };
const BUSY = new Set(['running', 'background']);

/** Whether an agent in this state is still at work (its turn, or background tasks after it). */
export const isBusyState = (state) => BUSY.has(state);
const REL_RANK = { created: 3, steers: 2, watches: 1 };

/** Agents in the order the UI lists them: blocked, running, failed, done; started before steered. */
export const sortAgents = (list) => [...list].sort((a, b) => (ORDER[a.state] ?? 5) - (ORDER[b.state] ?? 5) || (REL_RANK[b.rel] ?? 0) - (REL_RANK[a.rel] ?? 0));

/** Agents that keep a chat busy: started or steered by it (not only watched), not archived. */
export const ownedAgents = (agents) => (agents || []).filter((a) => a.rel !== 'watches' && !a.archived);

/**
 * Column and note for a card from Hermes' own column and the chat's agents.
 * `limit` (src/agent-limit.mjs limitState): an agent of the chat, or Hermes itself, is blocked by a usage
 * limit (or the work is being continued after it); the chat is not done and needs nobody, so it stays in
 * Doing however long that takes (an open permission or question still wins: Waiting).
 * `wake` (src/wake-state.mjs): a helper of the chat finished and its follow-up turn is on its way (the
 * notice waits to be injected, or was injected and the turn has not started): Doing, with no note of
 * its own, also over an agent that waits for a permission (Hermes answers that first). The chat's own
 * open permission or question still wins: Waiting.
 * @param {{ autoColumn: string, column: string, overridden: boolean, pending: number, system: boolean, agents: object[], limit?: object|null, wake?: boolean, t: (key: string, vars?: object) => string }} o
 * @returns {{ column: string, note: string }}
 */
export function agentColumn({ autoColumn, column, overridden, pending, system, agents, limit = null, wake = false, t }) {
  const owned = ownedAgents(agents);
  // The limited agent itself wants attention only because of its limit error (no open permission): the
  // limit handles it, it does not move the card to Waiting.
  const byLimit = (a) => limit && a.id === limit.agentId && !(a.pendingPermissions?.length || a.pendingCount);
  const blocked = owned.filter((a) => a.state === 'needs-attention' && !byLimit(a));
  const busy = owned.filter((a) => BUSY.has(a.state));
  let note = '';
  if (pending || system || (autoColumn !== 'waiting' && autoColumn !== 'doing')) return { column, note };
  // Paseo-only wording stays as it was; only background processes say so; only agents working in the
  // background count their tasks ("2 background tasks running"); any other mix says "agents".
  const own = busy.filter((a) => a.provider === 'hermes');
  const tasks = busy.every((a) => a.state === 'background') ? busy.reduce((n, a) => n + (a.backgroundTasks || 0), 0) : 0;
  const k = tasks ? (tasks === 1 ? 'bgTask' : 'bgTasks')
    : !own.length ? 'paseo' : own.length === busy.length && own.every((a) => a.kind === 'process') ? 'procs' : 'agents';
  const n = tasks || busy.length;
  if (blocked.length) {
    note = t('paseoBlocked', { title: blocked[0].title });
    if (autoColumn === 'waiting' && !overridden) column = wake ? 'doing' : 'waiting';
  } else if (busy.length && autoColumn === 'waiting') {
    note = t(`${k}RunningList`, { n, titles: busy.map((a) => a.title).join(', ') });
    if (!overridden) column = 'doing';
  } else if (busy.length) {
    note = t(`${k}Running`, { n });
  } else if (limit) {
    note = t(limit.state === 'resuming' ? 'limitResumingNote' : 'limitNote', { title: limit.agentTitle });
    if (autoColumn === 'waiting' && !overridden) column = 'doing';
  } else if (wake && autoColumn === 'waiting' && !overridden) {
    column = 'doing';
  }
  return { column, note };
}

/** Whether a chat still counts as busy for the inbox's done rule (same rule as the columns). */
export const agentsBusy = (agents) => ownedAgents(agents).some((a) => BUSY.has(a.state) || a.state === 'needs-attention');
