# Plugins

Plugins add tabs next to Board and Inbox. They run on the backend; every client (iOS, Android, the
desktop app, the app's web build) renders the views they return with its own components. No plugin code
runs in a client. Design and reasons: [ADR 0015](decisions/0015-plugin-host.md).

- [Using plugins](#using-plugins)
- [Installing a plugin](#installing-a-plugin): ZIP or URL, confirmation, update, remove
- [Writing a plugin](#writing-a-plugin): files, manifest, `ctx`, views, actions, tests, demo
- [HTTP API](#http-api)

## Using plugins

Settings → **Plugins** lists every plugin the backend offers, installed ones first, then the bundled
ones: icon, name, version, source (*installiert* / *gebündelt*), state and a switch. Switching one on shows
what it may do (its capabilities) and needs a yes. The **gear** opens its settings, a form generated from
the manifest, in the same place (on the desktop under the app's normal header, *Plugins › Name*; on a
phone as a screen). Secret fields are write-only: the app shows "set" or "not set", never the value. The
**⋯ menu** has *Einstellungen*, *Neu laden* (stop, load the code again, start; no backend restart),
*Logs anzeigen* (the last 200 lines: install, start, errors, the plugin's own `ctx.log`) and, for installed
plugins, *Entfernen*.

Deep links: `/settings?section=plugins`, `/settings/plugins/<id>` (also in the desktop app, where they open
inside the home screen); in the demo `/demo?settings=plugins/<id>`.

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

Plugin tabs render the same on every platform: the phone apps, the web app and the desktop app.

## Installing a plugin

Settings → Plugins → **Plugin installieren**, two ways:

- **ZIP-Datei:** pick a `.zip` or drop it on the dialog (desktop). The package is a plugin folder
  (`plugin.json`, `server.mjs`, more `.mjs`), either at the root of the ZIP or in one top-level folder (as
  GitHub's "Download ZIP" makes it). At most 10 MB packed, 50 MB unpacked, 500 files.
- **Von URL:** an https address of a `.zip`, a GitHub repository (`https://github.com/owner/repo`, its
  default branch), a tree (`…/tree/<ref>`) or a release (`…/releases/latest`, `…/releases/tag/<tag>`: its
  first `.zip` asset, else the source code).

**Prüfen** sends it to the backend, which unpacks and checks it without running anything (paths, no
symlinks, sizes, `plugin.json`, the import rules of [`server.mjs`](#servermjs)). The confirmation shows
name, version, id, source (as entered and as downloaded), size, tabs and the capabilities it asks for,
with the warning that plugins run with the backend's rights. **Installieren** puts it into
`<data>/plugin-packages/<id>/` and loads it at once, **switched off**; switching it on is the normal
consent. Installing a plugin that is already installed is an **update** (the dialog says which version
it replaces); it keeps its switch, settings and grants, and asks again if the new version wants more.
**Entfernen** deletes an installed plugin with its code, settings, secrets and storage. Bundled plugins
can only be switched off.

Errors come back as the backend's message: a broken ZIP or manifest (400), too big (413), an id that a
bundled plugin uses (409), a download that failed (502). Design and checks:
[ADR 0017](decisions/0017-installing-plugins-and-settings-layout.md).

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
smallest complete plugin and the host's test fixture; `server/plugins/mails/` is the full example: setup
states, timers, a cache with retention, an external action, its own provider connection (`net:<host>`,
`oauth`) kept in step with the board (archive, labels, threads handled elsewhere), and AI work in Hermes as a
tool-less completion (`hermes.llm`). Its mail providers are modules behind one interface (`providers.mjs`:
`ready`, `sync`, `mailbox` with `getThread`, `listLabels`, `label` / `unlabel`, `archive` / `unarchive`,
`createDraft`, `send`; today `google.mjs`), the AI part is `ai.mjs` (prompt, JSON answer, label choice). A
pattern worth copying: the plugin reads the outside data itself and hands Hermes only what the model needs,
marked as untrusted; Hermes never gets tools or credentials for it ([ADR 0025](decisions/0025-mails-provider-only.md)).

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
    { "key": "token", "type": "secret", "label": "API token" },
    { "key": "server", "type": "string", "label": "Server", "when": { "mode": "calm" } }  // shown only while mode is calm
  ],
  // only with the oauth capability (ADR 0024), see "Network and OAuth" below
  "oauth": { "provider": "Example", "authorizeUrl": "https://login.example.com/authorize", "tokenUrl": "https://auth.example.com/token", "scopes": ["read"], "pkce": true, "clientIdSetting": "clientId", "clientSecretSetting": "clientSecret" },
  "requires": { "hermesPlugins": [] },   // informational: companion plugins in Hermes (only with hermes.rpc)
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
| `hermes.chat` | `ctx.hermes.chat({ title, text })` → `{ sessionId }` | Create a prefilled Hermes chat in *New Task* (a draft): it runs only when the user sends it, so text built from outside content never reaches an agent with tools unseen. An action that returns `{ chat: { sessionId } }` opens it in the client. `ctx.hermes.findChat(sessionId)` → `{ sessionId }` or null: that chat if it still exists, under its current id (a started draft is followed to its session), so an item can open its chat again instead of creating another |
| `hermes.llm` | `ctx.hermes.complete({ instructions, input, task, maxTokens, temperature, timeoutMs })` → `{ text }` | One stateless completion with Hermes' model and no tools (the gateway's `llm.oneshot`): text in, text out. `task` (`[a-z][a-z0-9_]*`) selects Hermes' `auxiliary.<task>` settings (model, timeout); input up to 200 000 characters, `maxTokens` ≤ 16 000, 180 s default timeout. Put outside content in `input` between markers and say in `instructions` that it is data; nothing the model answers is run |
| `hermes.rpc:<companion>` | `ctx.hermes.rpc(companion, method, params, { timeoutMs })` | Call `plugin.<companion>.<method>` on the Hermes gateway (a companion Hermes plugin's `ctx.register_rpc`). No bundled plugin uses it |
| `net:<host>` | `ctx.http.fetch(url, { method, headers, body, timeoutMs, oauth })` → `{ status, ok, headers, text }` | https to exactly that host (one capability per host, no wildcards); redirects only to declared hosts; 30 s default timeout (≤ 120 s), answers up to 25 MB, a string body up to 10 MB. `oauth: true` adds the plugin's access token and retries once after a 401 with a refreshed one |
| `oauth` | `ctx.oauth.status()`, `ctx.oauth.token()`, `ctx.oauth.disconnect()` | An account connection described by the manifest's `oauth` block; the host runs the flow and keeps the tokens (see below) |

Always available: `ctx.id`, `ctx.manifest`, `ctx.settings()` (values with defaults, no secrets),
`ctx.secret(key)`, `ctx.hermes.connected()`, `ctx.emit(type, ids)` (`items` / `item` / `status`: clients
refetch), `ctx.status(state, message)` (`ok`, `setup`, `error`, shown in Settings), `ctx.every(ms, fn)` and
`ctx.after(ms, fn)` (timers that are cleared on stop and whose errors are logged, never thrown into the
backend), `ctx.log.info/warn/error`.

### Network and OAuth ([ADR 0024](decisions/0024-plugins-with-network-and-oauth.md))

A plugin never uses `fetch` itself (the host refuses the module); it declares each host as `net:<host>` and
calls `ctx.http.fetch`. To connect a user's account, add the `oauth` capability and an `oauth` block:

| Field | |
|---|---|
| `provider` | Name shown in the settings and the consent dialog ("Google") |
| `authorizeUrl`, `tokenUrl`, `revokeUrl?` | https; the hosts of `tokenUrl`, `revokeUrl` and `accountUrl` must be `net:` capabilities too |
| `accountUrl?`, `accountField?` | Read once after connecting (GET with the token) to show "connected as …" (`accountField`: a path like `emailAddress`) |
| `scopes` | Exactly what the plugin needs |
| `pkce` | Always `true` (S256) |
| `clientIdSetting`, `clientSecretSetting?` | A `string` and a `secret` setting of the plugin: the user's own OAuth client |
| `extraParams?` | Extra query parameters for the consent page (e.g. `access_type: offline`) |
| `when?` | Show the connection block only while these settings have these values |

The settings page gets a *Connection* block: *Connect with <provider>* opens the consent page, whose redirect
lands on the backend's loopback address (`/api/plugins/<id>/oauth/callback`, a one-time `state`); a device
elsewhere pastes the address the browser ended up on. Tokens stay in `data/plugins/oauth.json`; refresh, the
401 retry and *Reconnect* (setup state after `invalid_grant`) are the host's. After connecting or disconnecting
the plugin restarts, or gets `oauthChanged(ctx, status)` when it defines that hook.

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
| `checklist` | `id?`, `title?`, `items: [{ id, title, text?, button?, checked? }]`, `selectable?`, `defaultChecked?`, `itemFeedback?: { label?, placeholder? }`, `note?: { label?, placeholder? }`, `buttons?: [button]` | A list of items. `selectable`: a checkbox per item (starting at `defaultChecked`, an item's `checked` wins); `itemFeedback`: a small text field per item, folded until opened; `note`: one text field for the whole list; `buttons`: actions for the whole list, at its end. With any of these `id` is required and every action gets `input[id] = { items: { [itemId]: { checked, feedback } }, note }` (every item, ticked or not). Without them: a plain list, an item may have its own button |
| `draft` | `id`, `title?`, `value: { to, cc, subject, body }`, `editable?` | Its current value goes into every action's `input[id]` |
| `feedback` | `id`, `title?`, `placeholder?`, `button` | A text field; its text goes into `input[id]` |
| `buttons` | `buttons: [button]` | |
| `status` | `state: loading / error / info / success`, `text` | |
| `notice` | `notice: { tone, title, text, buttons }` | |

A button: `{ action, label, style: primary / secondary / destructive / ghost, effect: none / internal /
external, confirm?: { title, text, confirmLabel }, disabled?, hint? }`. Every action of a detail view gets
the values of all its `draft`, `feedback` and `checklist` (with inputs) sections as `input`, by section id.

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
- `server/test/plugins-install.test.mjs`: install from a ZIP and a URL (GitHub forms), broken archives,
  Zip-Slip, symlinks, limits and zip bombs, ids, the lint, update, remove, reload, logs, restart.
- `app/e2e/plugins.spec.ts`: the clients in demo mode, Chromium and WebKit, desktop and phone.
- `app/e2e/settings.spec.ts`: Settings navigation (desktop shell, phone screens, deep links) and the
  install flow in the demo (ZIP, URL, update, errors, remove).

### Demo mode

`demo.mjs` (default export `{ enabled, settings, secrets, storage, llm, gmail, delayMs }`) feeds the app's
demo mode (`app/src/lib/demo-plugins.ts`, add the plugin to `BUNDLED` there): the app runs the plugin's
`server.mjs` with the backend's core in memory; `llm(params)` answers `ctx.hermes.complete` (`llm.oneshot`)
and `gmail(url, init)` the plugin's https calls to `gmail.googleapis.com` (Mails' fake mailbox; Mails starts
connected, `?oauth=none` / `?oauth=reconnect` show the setup states). Open it with `/demo?tab=plugin:<id>` (and `&open=<item>` for a detail);
`/demo?plugins=off` is the demo without plugins. Fictional data only (`@example.com`). Installing is
simulated in the demo: any ZIP or https URL stages the fictional plugin *Lesezeichen* (a second install is
an update to 1.1.0); file names or URLs with `broken` or `fail` show the error paths.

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
| POST | `/api/plugins/install` | `{ file: { name, data } }` (base64 ZIP, ≤ 15 MB request) or `{ url }` | `PluginStaged` (token, manifest summary, source, size, `existing`) |
| POST | `/api/plugins/install/confirm` | `{ token, replace? }` | `{ plugin: PluginInfo }` (switched off) |
| DELETE | `/api/plugins/:id` | – | `{ ok }` (installed plugins only; bundled: 409) |
| POST | `/api/plugins/:id/reload` | – | `PluginInfo` |
| GET | `/api/plugins/:id/logs` | – | `{ logs: { at, level, message }[] }` (newest last, ≤ 200) |
| POST | `/api/plugins/:id/oauth/start` | – | `{ url, redirectUri, expiresAt }` (the client opens `url`) |
| GET | `/api/plugins/:id/oauth/callback` | `?code&state` (or `?error&state`) | an HTML page; **outside the auth gate**, only a valid, unused state counts (else 400) |
| POST | `/api/plugins/:id/oauth/complete` | `{ url }`: the redirect address, pasted | `{ ok, account, plugin }` |
| POST | `/api/plugins/:id/oauth/disconnect` | – | `{ ok, plugin }` (revoked at the provider when it can) |

`PluginInfo.source` is `bundled` or `installed` (with `installed: { from, kind, at }`). Plugins with an
`oauth` block have `PluginInfo.oauth`: `{ provider, scopes, clientConfigured, connected, account,
needsReconnect, error, connectedAt, redirectUri, when? }`, never a token.

Status codes: 404 unknown or switched off (install: unknown or expired token), 409 refused (needs consent,
capability not granted, approval invalid, expired or stale; install: an id of a bundled plugin, or already
installed without `replace`; never 401/403, which clients read as "device not authorized"), 400 a broken
package or request, 413 a package over the limits, 426 client too old for the view version, 502 the
plugin failed (install: the download failed), 504 it timed out.

SSE: `plugins` (the catalog changed: refetch `/api/plugins`) and `plugin` (`{ plugin, type, ids? }`:
refetch that plugin's views).
