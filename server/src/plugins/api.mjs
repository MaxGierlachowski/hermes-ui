// The plugin API: the only module a plugin (server/plugins/<id>/*.mjs) may import (checked when the host
// loads it and by server/test/plugins.test.mjs). Everything a plugin can do goes through the `ctx` the host
// hands to its hooks; this file only has the helpers to describe a plugin and its views.
// No Node imports: the app's demo mode runs bundled plugins in-process with the same core (core.mjs).
//
//   import { definePlugin, boardView, detailView, PluginError } from '../../src/plugins/api.mjs';
//   export default definePlugin({
//     async start(ctx) {},                                // switched on / backend started
//     async stop(ctx) {},                                 // switched off / settings changed
//     async board(ctx, { tab }) { return boardView({ columns, cards }) },
//     async detail(ctx, { item }) { return detailView({ id: item, title, revision, sections }) },
//     async move(ctx, { item, to }) {},
//     actions: {
//       archive: { effect: 'internal', async run(ctx, { item, input }) { return { message: 'Done' } } },
//       send: {
//         effect: 'external',
//         async prepare(ctx, { item, input }) { return { summary, details, revision, content } },  // what will happen
//         async run(ctx, { item, input, prepared }) { … },                                      // after approval
//       },
//     },
//     tabActions: { sync: { effect: 'internal', async run(ctx, { tab }) {} } },
//   });
//
// ctx (capability-gated, see docs/plugins.md): id, settings(), secret(key), storage, inbox, push,
// hermes.{connected, chat (a draft chat the user starts), findChat (that chat, if it still exists), complete (a tool-less completion), rpc}, http.fetch (net:<host>), oauth.{status, token, disconnect},
// emit(type, ids), status(state, message), every(ms, fn), after(ms, fn), log.

export const VIEW_VERSION = 1;
export const PLUGIN_API_VERSION = 1;
export const EFFECTS = ['none', 'internal', 'external'];
// The board's columns (shared/types.ts COLUMNS, ADR 0007): the default of every plugin board.
export const BOARD_COLUMNS = Object.freeze([
  { id: 'new', label: 'New', tone: 'default' },
  { id: 'doing', label: 'Doing', tone: 'info' },
  { id: 'waiting', label: 'Waiting', tone: 'warning' },
  { id: 'done', label: 'Done', tone: 'success' },
].map(Object.freeze));

/** An error with an HTTP status and a message the client may show. */
export class PluginError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'PluginError';
    this.status = status;
  }
}

const HOOKS = ['start', 'stop', 'board', 'detail', 'move', 'settingsChanged', 'oauthChanged'];

/** Checks the shape of a plugin definition and returns it frozen. */
export function definePlugin(def) {
  if (!def || typeof def !== 'object') throw new TypeError('definePlugin: expected an object');
  for (const k of HOOKS) if (def[k] != null && typeof def[k] !== 'function') throw new TypeError(`definePlugin: ${k} must be a function`);
  for (const group of ['actions', 'tabActions']) {
    for (const [name, a] of Object.entries(def[group] || {})) {
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) throw new TypeError(`definePlugin: invalid action name ${name}`);
      if (!a || typeof a.run !== 'function') throw new TypeError(`definePlugin: action ${name} needs run()`);
      if (!EFFECTS.includes(a.effect || 'none')) throw new TypeError(`definePlugin: action ${name} has an unknown effect`);
      if (a.effect === 'external' && typeof a.prepare !== 'function') throw new TypeError(`definePlugin: external action ${name} needs prepare()`);
      if (group === 'tabActions' && a.effect === 'external') throw new TypeError(`definePlugin: tab action ${name} cannot be external`);
    }
  }
  return Object.freeze({ ...def, actions: Object.freeze({ ...(def.actions || {}) }), tabActions: Object.freeze({ ...(def.tabActions || {}) }) });
}

/** A board view (viewVersion 1): cards, allowed moves, tab buttons, a notice; columns only when not the board's. */
export function boardView({ columns, cards = [], moves, actions, notice, updatedAt } = {}) {
  return { viewVersion: VIEW_VERSION, kind: 'board', ...(columns?.length ? { columns } : {}), cards, ...(moves ? { moves } : {}), ...(actions ? { actions } : {}), ...(notice ? { notice } : {}), ...(updatedAt ? { updatedAt } : {}) };
}

/** A detail view (viewVersion 1): ordered sections; `revision` changes whenever the item changes. */
export function detailView({ id, title, subtitle, column, revision, sections = [] }) {
  if (!id || !title) throw new TypeError('detailView: id and title are required');
  return { viewVersion: VIEW_VERSION, kind: 'detail', id: String(id), title: String(title), ...(subtitle ? { subtitle } : {}), ...(column ? { column } : {}), revision: String(revision ?? ''), sections };
}

/** Text from outside (mail bodies, connector output) for a Markdown section: no HTML, bounded. */
export function plainText(s, max = 20000) {
  const t = String(s ?? '').replace(/\r\n?/g, '\n');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
