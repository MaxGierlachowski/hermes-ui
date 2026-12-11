# 0015: Plugins: bundled backend modules, declarative views, capabilities and approvals

- **Status:** Accepted
- **Date:** 2026-12

## Context

Hermes UI should get additions that anyone can switch on and configure, like the plugin systems of
Paseo and Hermes. The first one is a "Mails" tab next to Board and Inbox: one card per mail thread in
columns, a summary of the whole thread, proposed actions and a reply draft per thread, approve as a
draft or send, feedback and regenerate. It has to work with any mail connector, on every client
(iOS, Android, the desktop app, the app's web build), without breaking the board or the inbox and
without new security holes.

What others do (research before this record):

| System | Model | Mobile | Isolation | Lesson |
|---|---|---|---|---|
| Paseo | TS plugin: server half in a Node child process, client half compiled by the daemon and evaluated in every app, phones included | by shipping JS to the phone | none ("trusted, unsandboxed"), owner-level API | good anatomy (manifest, lifecycle, settings, UI slots); shipping code into store apps conflicts with App Store 2.5.2; no permission model |
| Hermes Agent | several systems (Python plugins with `register(ctx)`, portable packages, desktop JS plugins, dashboard plugins, providers, hooks) | desktop JS plugins on desktop/web only | consent + audit, no sandbox; per-plugin `mcp_allowlist` default-deny | scoped ctx, schema-driven settings, secrets as names, namespaced RPC `plugin.<id>.*`, `ctx.call_mcp`, `ctx.llm.complete_structured` |
| Raycast, Shopify UI extensions, Slack Block Kit, Adaptive Cards | the plugin returns a declarative tree of host components | yes, natively | plugin code never runs in the client | the only model that works on iOS/Android without shipping code |
| Mattermost | web-app plugins | no; a data-driven layer came later | – | client-code plugins do not reach mobile |
| VS Code, Grafana, Figma, MCP Apps | separate process or sandbox, contributions in the manifest | partly (iframes) | process or sandbox | contribution points in the manifest, capabilities declared up front; sandbox escapes happen |

## Decision

1. **One plugin format.** `server/plugins/<id>/plugin.json` (manifest) + `server.mjs` (the backend half)
   + optional `demo.mjs` (fixtures for the demo mode); a plugin that needs Hermes ships a companion Hermes
   plugin separately (the Mails plugin: `hermes-plugins/hermes-ui-mail/`). No other plugin types.
2. **No plugin code in any client.** Plugins return **declarative views** (versioned JSON, `viewVersion`
   1) built from host primitives: `board` (columns, cards, allowed moves, tab buttons, a notice) and
   `detail` (sections `markdown`, `facts`, `messages`, `checklist`, `draft`, `feedback`, `buttons`,
   `status`, `notice`). `app/` renders them with its own components on iOS, Android, the web build and
   the desktop app. Unknown section types and SSE events are ignored or shown as a placeholder.
3. **The backend half runs through a narrow `ctx`.** v1 runs first-party plugins bundled in the repo,
   in-process. A plugin module may import only `server/src/plugins/api.mjs` and its own sibling modules;
   the host refuses anything else and ambient authority (`process`, `fetch`, `eval`, …) when it loads a
   plugin, and a test checks every bundled plugin. The ctx is async and JSON-only, so a later version can
   move third-party plugins into a child process without changing the API.
4. **Anyone can switch plugins on and configure them** in Settings → Plugins. State lives on the backend
   in `<data>/plugins/config.json` (0600); secrets (settings of type `secret`) in
   `<data>/plugins/secrets.json` (0600) or `HERMES_UI_PLUGIN_<ID>_<KEY>`, write-only: no API response
   contains them. Switching on shows the requested capabilities and needs consent; a newer version that
   asks for more waits for consent again (state `consent`). No install from a URL in v1.
5. **Capabilities, default deny:** `storage`, `inbox`, `push`, `hermes.chat` (create a prefilled chat in
   New Task that runs only when the user sends it),
   `hermes.rpc:<companion>` (call `plugin.<companion>.*` on the gateway). No raw network, file system or
   environment.
6. **Side effects need a human.** Every action has an `effect`: `none`, `internal` or `external`.
   An external one (send a mail, delete, …) needs the plugin setting that allows it (default off), the
   client's confirmation showing the backend's summary, and a server-issued approval: a one-time token,
   valid 5 minutes, bound to the item revision and a hash of the exact content. A changed or stale draft
   cannot be sent with an old approval. Every external action leaves an inbox entry (who, what, when).
7. **AI work and connector access stay in Hermes.** Hermes UI holds no mail credentials and no LLM keys.
   The companion Hermes plugin uses `ctx.call_mcp` (Hermes' own default-deny `mcp_allowlist`) for
   mailbox I/O and `ctx.llm.complete_structured` (schema-validated, **no tools**) for summaries,
   proposals and drafts; mail content is marked as untrusted data. A prompt injection in a mail cannot
   make an agent with tools act.
   *Later:* Mails now reaches the mailbox through its own provider connection and does the AI work through
   `hermes.llm` (the gateway's tool-less `llm.oneshot`); the companion is gone ([ADR 0024](0024-plugins-with-network-and-oauth.md),
   [ADR 0025](0025-mails-provider-only.md)). Hermes UI still holds no LLM keys.
8. **Mobile and compatibility.** Plugin tabs are additive: Board and Inbox look and behave exactly the
   same when no plugin is on (checked with screenshots before/after). Clients send their `viewVersion`
   and the language with each view request; the backend answers 426 to clients that are too old.
9. **Push carries no content** from plugins by default ("3 new mails"), under its own push switch
   `plugins`.
10. **web/ (the PWA):** plugin tabs appear as a hint to open them in the app; full rendering later.
11. **Demo mode runs the same core.** `server/src/plugins/core.mjs` has no Node imports; the app's demo
    mode (`/demo?tab=plugin:<id>`) runs it with the bundled plugins in memory and each plugin's
    `demo.mjs` fixtures, so the demo shows what a backend would. With a real backend the app runs no
    plugin code.

12. **Plugin boards use the board's columns by default** (addendum of 2026-12-01, before release of the
    Mails plugin's first version): a board view without columns gets New / Doing / Waiting / Done with the
    meaning of ADR 0007 and is drawn with the board's own parts; a finer status goes into a badge. Own
    columns stay possible (manifest tab or view) but are not the default. Mails uses the board columns.

## Consequences

- One API surface: `GET /api/plugins`, `PUT /api/plugins/:id`, `GET …/tabs/:tab`, `POST …/tabs/:tab/actions/:action`,
  `GET …/items/:item`, `POST …/items/:item/move`, `POST …/items/:item/actions/:action`, all behind the
  existing auth gate (token, device, iroh or proxy). SSE `plugins` (catalog changed) and `plugin`
  (`{plugin, type, ids}`: refetch).
- Plugin refusals are 409, never 401/403: clients read those as "this device is not authorized".
- Plugin crashes are the plugin's: a hook that throws answers 502 and is logged; timers run through
  `ctx.every` / `ctx.after`, which catch. The rest of the backend keeps running.
- Expressiveness is limited to the primitives. New needs mean a host release (versioned views).
- Bundled plugins are reviewed code with full backend authority; the import check is a tripwire, not a
  sandbox. Third-party plugins need the child-process runner first. *Update:* installing plugins from a
  ZIP or a URL (staged, checked, confirmed, switched off by default) came with
  [ADR 0017](0017-installing-plugins-and-settings-layout.md); the runner is still open.

## Alternatives considered

- **Paseo-style client code (JS evaluated in the app):** works on phones only by shipping code to the
  device (App Store 2.5.2, XSS reaches the bearer token). Not for v1.
- **WebView/iframe views (MCP Apps style):** expressive, but not native, fragile in WKWebView and under
  App Store 4.7 duties. A possible later escape hatch.
- **Mail access in the Hermes UI backend (IMAP/SMTP, OAuth):** would put credentials and an LLM key into
  Hermes UI and duplicate what Hermes already has (MCP servers, model access). Rejected.
- **A full agent run per mail (tools on):** a prompt injection in a mail could make it act. The companion
  uses tool-less structured completions instead; anything that needs tools goes into a visible chat.
- **Device scopes for send:** sending is gated by setting + confirmation + approval hash in v1; per-device
  scopes are a follow-up.

See also: [plugins.md](../plugins.md), [security.md](../security.md#plugins).
