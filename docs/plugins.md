# Plugins

Plugins add tabs next to Board and Inbox. They run on the backend; every client (iOS, Android, the
desktop app, the app's web build) renders the views they return with its own components. No plugin code
runs in a client. Design and reasons: [ADR 0015](decisions/0015-plugin-host.md).

- [Using plugins](#using-plugins)
- [Writing a plugin](#writing-a-plugin): files, manifest, `ctx`, views, actions, tests, demo
- [HTTP API](#http-api)

## Using plugins

Settings → **Plugins** lists every plugin the backend offers. Switching one on shows what it may do
(its capabilities) and needs a yes. **Configure** opens its settings, a form generated from the manifest.
Secret fields are write-only: the app shows "set" or "not set", never the value.

A switched-on plugin's tab appears in the phone's bottom bar, in the desktop header (⌘5 … ⌘9, in header
order) and in the ⌘K palette. A card opens its detail: on a phone as a screen, on the desktop next to the
board. Cards move by the menu (right click on the desktop, long press on touch screens) or by dragging
them onto another column (desktop).

Actions that leave the machine (sending a mail, deleting something) are **external**: the app shows what
exactly will happen (the backend's summary) and runs it only after the confirmation. The approval is good
once, for 5 minutes, and only for that state of the item; if the item or the text changed, the app asks
again. Every external action leaves an entry in the inbox.

Plugins can be switched off for the whole backend with `HERMES_UI_PLUGINS=off`
([configuration.md](configuration.md)). The example plugin is a developer fixture: it is listed only with
`HERMES_UI_PLUGINS_DEV=on` (and in the demo).

The web UI (`web/`) shows plugin tabs as a hint to open them in the app.

## Writing a plugin

### Files

```
server/plugins/<id>/
  plugin.json   manifest
  server.mjs    the backend half (default export: definePlugin({...}))
  demo.mjs      optional: fixtures for the demo mode (fictional data only)
  *.mjs         optional: more modules of the plugin, imported as ./name.mjs
```

A plugin module may import **only** `../../src/plugins/api.mjs` and its own `./*.mjs` siblings, and must not
use `process`, `globalThis`, `fetch`, `WebSocket`, `eval`, `new Function`, `require` or dynamic
`import()`. The host refuses a plugin that does (`lintPluginSource` in `server/src/plugins/host.mjs`), and
`server/test/plugins.test.mjs` checks every bundled plugin. Everything else goes through `ctx`.

v1 loads only plugins bundled in the repository (reviewed code). `server/plugins/example/` is the
smallest complete plugin and the host's test fixture; `server/plugins/mails/` (with its companion Hermes
plugin `hermes-plugins/hermes-ui-mail/`) is the full example: setup states, timers, a cache with retention,
an external action and AI work in Hermes.

### Manifest (`plugin.json`)

```jsonc
{
  "id": "example",                 // [a-z][a-z0-9-]{0,39}, same as the folder
  "name": "Example",
  "version": "0.1.0",              // semver
  "apiVersion": 1,
  "description": "…",
  "icon": "puzzle",                // lucide name from the clients' list (puzzle, mail, inbox, calendar, list-todo, …)
  "capabilities": ["storage", "inbox"],
  "tabs": [{ "id": "example", "label": "Example", "view": "board" }],
  "settings": [
    { "key": "greeting", "type": "string", "label": "Greeting", "default": "Hello" },
    { "key": "limit", "type": "number", "label": "Cards", "min": 1, "max": 50, "default": 3 },
    { "key": "mode", "type": "enum", "label": "Mode", "options": [{ "value": "calm", "label": "Calm" }] },
    { "key": "allowPublish", "type": "boolean", "label": "Allow publishing", "default": false },
    { "key": "tags", "type": "string[]", "label": "Tags" },
    { "key": "token", "type": "secret", "label": "API token" }
  ],
  "requires": { "hermesPlugins": [] },   // informational: companion plugins in Hermes
  "dev": false                            // true = listed only with HERMES_UI_PLUGINS_DEV=on
}
```

Tab ids on the clients: `plugin:<id>` when the tab's id is the plugin's id, else `plugin:<id>.<tab>`.
Deep links: `#/plugin:<id>` and `#/plugin:<id>/<item>`.

### Capabilities

Granted all together when the user switches the plugin on; nothing else is available (default deny).

| Capability | ctx | What it allows |
|---|---|---|
| `storage` | `ctx.storage.get/set/delete/list` | JSON values in `<data>/plugins/<id>/<key>.json` (0600, at most 5 MB each) |
| `inbox` | `ctx.inbox.add({ title, text, body, level, item, key })` | Inbox entries (source `plugin`, grouped by the plugin's name; `item` makes "Open" jump to it; `key` makes it idempotent) |
| `push` | `ctx.push.notify({ title, body, item })` | A notification under the device switch "Plugins". Put no content in it ("3 new mails"), see [security.md](security.md#push-payloads) |
| `hermes.chat` | `ctx.hermes.chat({ title, text })` → `{ sessionId }` | Create a prefilled Hermes chat in *New Task* (a draft): it runs only when the user sends it, so text built from outside content never reaches an agent with tools unseen. An action that returns `{ chat: { sessionId } }` opens it in the client |
| `hermes.rpc:<companion>` | `ctx.hermes.rpc(companion, method, params, { timeoutMs })` | Call `plugin.<companion>.<method>` on the Hermes gateway (a companion Hermes plugin's `ctx.register_rpc`) |

Always available: `ctx.id`, `ctx.manifest`, `ctx.settings()` (values with defaults, no secrets),
`ctx.secret(key)`, `ctx.hermes.connected()`, `ctx.emit(type, ids)` (`items` / `item` / `status`: clients
refetch), `ctx.status(state, message)` (`ok`, `setup`, `error`, shown in Settings), `ctx.every(ms, fn)` and
`ctx.after(ms, fn)` (timers that are cleared on stop and whose errors are logged, never thrown into the
backend), `ctx.log.info/warn/error`.

### `server.mjs`

```js
import { definePlugin, boardView, detailView, PluginError } from '../../src/plugins/api.mjs';

export default definePlugin({
  async start(ctx) {},                                // switched on, or the backend started
  async stop(ctx) {},                                 // switched off; settings changed (unless settingsChanged)
  async settingsChanged(ctx, settings) {},            // optional: instead of stop + start
  async board(ctx, { tab, lang }) { return boardView({ cards, moves, actions, notice, updatedAt }); },  // + columns only if not the board's
  async detail(ctx, { item, lang }) { return detailView({ id: item, title, subtitle, column, revision, sections }); },
  async move(ctx, { item, to, lang }) {},
  actions: {
    archive: { effect: 'internal', async run(ctx, { item, input, actor, lang }) { return { message: 'Archived' }; } },
    send: {
      effect: 'external',
      async prepare(ctx, { item, input }) { return { summary: 'Send "…" to …', details: body, revision, content }; },
      async run(ctx, { item, input, prepared }) { /* exactly prepared.content */ },
    },
  },
  tabActions: { sync: { effect: 'internal', async run(ctx, { tab }) {} } },
});
```

- Every hook gets `lang` (`de` or `en`, from the client). Texts you do not translate stay English.
- Throw `new PluginError(message, status)` for a refusal the user should read (4xx). Anything else that
  throws is a plugin error: logged, answered with 502, the backend keeps running. Hooks time out after
  30 s, actions after 180 s.
- `move`: the board's `moves` decide what the clients offer (`{ column: ['target', …] | '*' }`); check
  the target in `move()` as well.

### Views (viewVersion 1)

Types: `shared/plugins.ts`.

**Board:** `cards: [{ id, column, title, subtitle, preview, badges: [{ label, tone }], time, unread }]`,
`moves`, `actions` (tab buttons), `notice: { tone, title, text, buttons }` (setup hints, errors),
`updatedAt`. Tones: `default`, `info`, `success`, `warning`, `danger`, `muted`.

**Columns: the board's by default.** A board without columns gets the board's own (`BOARD_COLUMNS` in
`shared/plugins.ts` and `api.mjs`: `new`, `doing`, `waiting`, `done`, the meaning of
[ADR 0007](decisions/0007-done-only-by-user.md): New = not looked at, Doing = work in progress, Waiting =
the user's turn, Done = only by the user). The view then carries `boardColumns: true` and clients draw it
with the board's parts (the phone's column tabs, the status dot that pulses in Doing); cards move freely
unless the view sets `moves`. Put a finer status into a **badge** instead of another column. Own columns
are possible but not the default: `columns: [{ id, label, tone }]` in the manifest tab
(`"tabs": [{ "id": "x", "label": "X", "view": "board", "columns": [...] }]`) or in the view; the example
plugin does that.

**Detail:** `revision` (changes whenever the item changes) and `sections`, in order:

| Section | Fields | Notes |
|---|---|---|
| `markdown` | `title?`, `text` | The app's Markdown renderer; raw HTML shows as text |
| `facts` | `title?`, `items: [{ label, value }]` | |
| `messages` | `title?`, `collapsed?`, `messages: [{ id, from, to?, date?, text }]` | Plain text, collapsible |
| `checklist` | `title?`, `items: [{ id, title, text?, button? }]` | Proposed actions, each with its own button |
| `draft` | `id`, `title?`, `value: { to, cc, subject, body }`, `editable?` | Its current value goes into every action's `input[id]` |
| `feedback` | `id`, `title?`, `placeholder?`, `button` | A text field; its text goes into `input[id]` |
| `buttons` | `buttons: [button]` | |
| `status` | `state: loading / error / info / success`, `text` | |
| `notice` | `notice: { tone, title, text, buttons }` | |

A button: `{ action, label, style: primary / secondary / destructive / ghost, effect: none / internal /
external, confirm?: { title, text, confirmLabel }, disabled?, hint? }`. Every action of a detail view gets
the values of all its `draft` and `feedback` sections as `input`, by section id.

Clients show a placeholder for section types they do not know. Add fields, never change their meaning;
a breaking change needs a new `viewVersion`.

### External actions and approvals

1. The client posts the action without an approval. The host calls `prepare()` and returns
   `{ needsApproval, approval: { token, summary, details, hash, expiresAt } }`. Nothing has happened.
2. The client shows `summary` and `details` and, after a yes, posts again with `approval: token`.
3. The host checks the token (this plugin, item and action; not expired; then it is used up), calls
   `prepare()` again and compares the hash over `{ revision, content }`. Only if it matches does `run()`
   get `prepared`. Run exactly `prepared.content`.
4. An inbox entry records the action, its summary, who approved it and whether it worked.

Gate dangerous actions with a setting as well (default off) and leave them out of the view when they are
not possible (`prepare()` should refuse them too).

### Tests

- `server/test/plugins.test.mjs`: the host over HTTP with the example plugin, and the core with
  in-memory adapters. Copy its `core()` helper to test a plugin without a server: `createPluginCore`
  with a memory `storage`, a fake `hermes.call` and `handle(method, path, body)`.
- `app/e2e/plugins.spec.ts`: the clients in demo mode, Chromium and WebKit, desktop and phone.

### Demo mode

`demo.mjs` (default export `{ enabled, settings, rpc }`) feeds the app's demo mode
(`app/src/lib/demo-plugins.ts`, add the plugin to `BUNDLED` there): the app runs the plugin's
`server.mjs` with the backend's core in memory, `rpc(method, params)` answers `ctx.hermes.rpc` calls in
place of the companion. Open it with `/demo?tab=plugin:<id>` (and `&open=<item>` for a detail);
`/demo?plugins=off` is the demo without plugins. Fictional data only (`@example.com`).

## HTTP API

All behind the normal authentication (token, device cookie, iroh, or the proxy in proxy mode).
Views take `?v=<viewVersion>&lang=de|en`.

| Method | Path | Body | Answer |
|---|---|---|---|
| GET | `/api/plugins` | – | `{ plugins: PluginInfo[], viewVersion, enabled }` |
| GET / PUT | `/api/plugins/:id` | `{ enabled?, consent?, settings?, secrets? }` | `PluginInfo` (secrets as `{ configured }`) |
| GET | `/api/plugins/:id/tabs/:tab` | – | board view |
| POST | `/api/plugins/:id/tabs/:tab/actions/:action` | `{ input? }` | `{ ok, message?, chat? }` |
| GET | `/api/plugins/:id/items/:item` | – | detail view |
| POST | `/api/plugins/:id/items/:item/move` | `{ to }` | `{ ok }` |
| POST | `/api/plugins/:id/items/:item/actions/:action` | `{ input?, approval? }` | `{ ok, message?, chat?, view? }` or `{ ok: false, needsApproval, approval }` |

Status codes: 404 unknown or switched off, 409 refused (needs consent, capability not granted, approval
invalid, expired or stale; never 401/403, which clients read as "device not authorized"), 426 client too
old for the view version, 502 the plugin failed, 504 it timed out.

SSE: `plugins` (the catalog changed: refetch `/api/plugins`) and `plugin` (`{ plugin, type, ids? }`:
refetch that plugin's views).
