# Changelog

All notable changes. The backend and the app (phone, web, desktop) share one repository. Releases are
tagged `vX.Y.Z` (backend tarball, web app zip, desktop DMG; [docs/releasing.md](docs/releasing.md#release-vxyz));
store builds of the phone app `app-vX.Y.Z` (version and build number in `app/version.json`; up to 0.3.0:
`mobile-app-vX.Y.Z`). Desktop pre-releases before 0.4.0 were tagged `desktop-spike-N`.

## 0.7.0 – 2026-12-11

**Backend changed** (deploy the backend). Nothing to change in Hermes.

### Mails 0.5.0: the proposed actions as one checklist, one Hermes chat per thread
- **One card for the work besides the reply:** the proposed actions are a list with a checkbox each (ticked to
  start), a small feedback field per action (folded until opened) and a feedback field for the whole mail.
- **One button, "Do it with Hermes":** it prefills **one** chat in New Task with the ticked actions and their
  feedback, the unticked ones explicitly as "do not", the feedback for the mail, the summary and the thread
  (marked as untrusted, last). As before, the chat runs only when you send it.
- **The card links its chat:** pressing again opens that chat (also after it was started) instead of a new
  one; *New chat* starts another after a confirmation. A deleted or discarded chat is forgotten.
- **Removed:** the button per action (`do-0` … `do-5`, one chat per action) and *Open as chat* (the same chat
  now). The reply draft (create as draft, send with confirmation, feedback → propose again) is unchanged.

### Plugins
- `checklist` sections gain optional fields: `selectable`, `defaultChecked`, item `checked`, `itemFeedback`,
  `note` and `buttons`. With them, every action gets the list as `input[id]` =
  `{ items: { [itemId]: { checked, feedback } }, note }`. viewVersion stays 1; older clients show the plain list.
- `ctx.hermes.findChat(sessionId)` (capability `hermes.chat`): the chat a plugin opened, under its current id
  (a draft that was started is followed to its session), or null when it is gone. The example plugin uses it.

## App 0.8.0 (build 11) – 2026-12-11

Phone app (Android/iOS) build from `main` after Hermes UI 0.7.0:
- **Mails:** proposed actions with checkboxes, a feedback per action and for the whole mail, and one
  "Do it with Hermes" (one chat per thread; "Open chat" / "New chat" afterwards).
- **Plugins:** a checkbox component (`components/ui/checkbox.tsx`) and the new `checklist` fields.
- Needs backend 0.7.0 or later for the checklist; with an older backend the app shows the previous list.

## 0.6.0 – 2026-12-11

**Backend changed** (deploy the backend). **Companion `hermes-ui-mail` removed:** delete
`~/.hermes/plugins/hermes-ui-mail` and `plugins.entries.hermes-ui-mail` in Hermes' `config.yaml`; nothing replaces
it in Hermes. Needs a Hermes gateway with `llm.oneshot`.

### Mails 0.4.0: only its own provider connection (ADR 0025)
- **No MCP / Hermes connector any more.** Mails reads and writes the mailbox only through its own provider
  modules (`providers.mjs`; today Google, `google.mjs`). Setting *Mail provider* (`provider`, only `google`)
  replaces *Mailbox connection* (`connector`); *Mail MCP server*, *Connector type* and *Custom mapping* are gone,
  and so are "Find servers", the companion / allow-list / connector hints and the "cannot archive / cannot send"
  paths.
- **Hermes does only the AI work**, on the thread Mails hands it: summary, proposed actions, reply draft and
  labels as one completion without tools (`llm.oneshot`), mail marked as untrusted. Model and timeout can be
  set in Hermes under `auxiliary.hermes_ui_mail`. While Hermes is away, or too old for `llm.oneshot`, the
  mailbox keeps syncing, new threads wait in New and the tab says why.
- **Migration:** an instance that used the Hermes connector waits in setup until Google is connected; the
  cards stay (Gmail thread ids). The update asks for consent again (new capability `hermes.llm`).

### Plugins: capability `hermes.llm`
- `ctx.hermes.complete({ instructions, input, task, maxTokens, temperature, timeoutMs })` → `{ text }`: one
  stateless completion with Hermes' model through the gateway's `llm.oneshot`, no tools, bounded input and
  output. `hermes.rpc:<companion>` stays for other plugins.

### Removed
- `hermes-plugins/hermes-ui-mail` (MCP adapters, presets, `mcp_allowlist`, argument mapping, all mailbox RPCs,
  `analyze` / `classify_labels`, tests, README), its CI job, `npm run test:companion` and its folder in the
  release tarball.
- Demo: `?mails=google` is gone; Mails runs against a fake Gmail (`?oauth=none|reconnect` for the setup states).

## 0.5.0 – 2026-12-11

**Backend changed** (deploy the backend; update the companion `hermes-ui-mail` to 0.2.1 in Hermes).

### Plugins: network and OAuth capabilities (ADR 0024)
- **`net:<host>`**: `ctx.http.fetch` to declared https hosts only (also after redirects), with timeout and size
  limits; the lint still refuses a bare `fetch`.
- **`oauth`**: a manifest `oauth` block; the backend runs the authorization-code flow with PKCE and a one-time
  state, the redirect to its own loopback address (`/api/plugins/:id/oauth/callback`, the only plugin route
  outside the auth gate), keeps the tokens in `data/plugins/oauth.json` (0600, never sent to clients),
  refreshes them, asks to reconnect after `invalid_grant` and revokes on disconnect. `ctx.oauth.status/token/disconnect`.
- **Settings:** a *Connection* block (connected as …, connect, disconnect, paste the redirect address on a
  device without loopback); settings fields with `when` show only for the chosen option; the consent dialog
  names hosts and the account.

### Mails 0.3.0: its own Gmail connection
- Setting *Mailbox connection*: **Google** (Gmail REST API, scope `gmail.modify`) or **Hermes** (the companion
  and an MCP server, as before; the default, so an update changes nothing until you switch).
- Google: first a full list, then only Gmail's history every minute; archived, labelled, deleted threads and
  new messages show within a minute. Archive, labels, drafts in the thread (In-Reply-To, References) and
  sending with the approval go straight to Gmail; Hermes does only the AI work, and the mailbox keeps working
  while Hermes is away. Backoff on 429/5xx.
- The update asks for consent to the new capabilities (`oauth`, `net:gmail.googleapis.com`,
  `net:oauth2.googleapis.com`): Mails waits until you agree in Settings → Plugins → Mails.
- Default sync interval 1 minute (Hermes connector: at most every 5 minutes).

### Companion hermes-ui-mail 0.2.1
- The thread preset lists with `pageSize` / `pageToken`; an argument a server rejects by name is left out and
  remembered instead of failing every sync (`Unknown name "max_results"`). Tool schemas in OpenAI format are read.

## App 0.7.0 (build 10) – 2026-12-11

Phone app (Android/iOS) build from `main` after Hermes UI 0.6.0. Everything the app gained since
`app-v0.6.0-beta`:
- **Mails:** the plugin connects to the mailbox itself (Gmail API + OAuth, ADR 0024/0025). Settings show a
  "Connection" block (connect / connected as … / reconnect / disconnect) and a "paste the redirect URL"
  fallback for connecting from the phone.
- **Plugins:** the consent dialog lists network hosts, the OAuth account and scopes, and the new
  `hermes.llm` capability; settings fields can depend on another setting (`when`).
- Needs backend 0.6.0 or later for Mails.

## App 0.6.0 (build 9) – 2026-12-04

Phone app (Android/iOS) build from `main` after the one-codebase merge (0.4.0). Everything the app
gained since `app-v0.5.3-beta`:
- **Chat tab:** quick questions without a card, one session per message, Slack-like threads (ADR 0022).
- **New chat:** per-chat model picker (signed-in providers, rate-limited models marked).
- **Threads:** long chats open at the newest message and load older pages on scroll-up; search hits
  in older messages open at the message.
- **Live updates:** heartbeat watchdog, jittered reconnect, one resync after a backend restart.
- **Usage limits:** one "Limit reached" indicator on the card, above the composer and in the header;
  the work continues by itself.
- **Inbox:** automations (cron, webhooks, `hermes-ui notify`) with source filter, groups and chat jump.
- **Plugins** (tabs, Settings → Plugins, Mails), **Skills & MCPs** tab, redesigned **Settings**.
- **Files:** file chips, file cards, in-app preview with download (PDF, images, video, code, CSV).
- **Agents:** agent cards stay attached to the right chat (labels, successors); background agents keep
  a chat in Doing.
- **Pairing** with a Hermes UI behind an agentbox (`base=` in pairing links).
- Needs backend 0.4.0 or later for the model picker, paging and live resync.

## 0.4.0 – 2026-12-04

### One codebase: the app's web export is the web app; `web/` removed
- **The Expo app is the only UI** on iOS, Android, the web and the desktop. The Vite / shadcn web UI
  (`web/`) is removed, with its e2e suite and screenshots, `scripts/measure-ui.mjs`,
  `scripts/ui-compare.mjs`, the `web` workspace, the macOS `ui-tests` CI job and `npm run lint`. Why:
  [ADR 0012](docs/decisions/0012-universal-app.md) (now accepted) and
  [ADR 0023](docs/decisions/0023-web-app-is-the-expo-export.md).
- **The backend serves the web app** (`app/dist-web`, the default `HERMES_UI_DIR`; `npm run build` builds
  it) at `/` and below `HERMES_UI_BASE_PATH`. One build for every path: it carries a placeholder base
  (`/__hermes_ui_base__`) that the backend replaces in `index.html` and the JS bundles while serving;
  `app/scripts/web-base.mjs` does it for static copies. A missing build file is a 404, never `index.html`.
- **Sign-in on the backend's own page:** the app talks to the backend on its own origin with the device
  cookie; token mode asks for `HERMES_UI_TOKEN` on the pairing screen, proxy mode shows "sign in at the
  proxy". "Forget connection" signs out.
- **PWA:** `app/public/` (index.html template, manifest, icons, `sw.js`). The worker caches the app
  shell (offline start), shows **Web Push** notifications and opens their chat or inbox entry on a click.
  Settings → Notifications → *Push (Web Push)* (iOS: install to the home screen first); Settings →
  General → *Install app*.
- **Old installs update in place:** the new `sw.js` sits at the old worker's path and takes over at once,
  the manifest keeps its identity (no `id`), the old web UI's pairing (`hk_remote`) is taken over, the
  device cookie and iroh identity stay. Nobody has to reinstall or pair again.
- **Start links on the web:** `#iroh=…` pairs, `#/board/<id>`, `#/inbox/…`, `#/chat/<id>` open their
  target, `?compose=<text>` opens a new chat prefilled; `/thread/<id>` opened by its URL loads the chat.
- **GitHub Pages:** the landing page (moved to `site/`) at the root, the web app at `/app/`
  (`scripts/build-pages.mjs`); the app's worker stays at the root so installs from before keep their
  registration and push subscription ([site/LANDING.md](site/LANDING.md)).
- **Releases `vX.Y.Z`:** the release workflow attaches the backend tarball (with `app/dist-web`) and a zip
  of the static web app; the desktop DMG is built on a Mac and attached by hand.
- **Development continues on `main`.**
- **Backend changed.** Update the backend and run `npm --prefix app ci && npm run build` once.

### Live updates that resync themselves (port of #19)
- The event stream starts with `hello` (backend process id, UI build, heartbeat) and sends `ping` every
  15 s. A stream that delivers nothing for three heartbeats is replaced, a broken one reopened with
  backoff (1 s → 15 s, ±20 % jitter); after a reconnect or a backend restart the app refetches its state
  exactly once.
- A browser tab on the backend's own page shows "New version available" when the backend serves a newer
  build; unsent composer text survives the reload.
- **Backend changed.**

### Model picker per chat (port of #20)
- New chat: pick a provider and model for that one chat (`GET /api/models`, the models Hermes offers for
  this profile; limited ones marked). Hidden when the gateway cannot list them; "Default" keeps the
  gateway's model. `POST /api/quick` takes the same pair. See [features.md](docs/features.md).
- **Backend changed.**

### Long chats load page by page (port of #30)
- A thread opens with its latest 60 messages; scrolling to the top loads the next older page in place
  (the visible message stays put). A search hit further back opens the thread at that message, marked.
- `GET /api/sessions/:id` returns the latest 60 plus `hasMore` (`?around=<message id>` for a search hit);
  `GET /api/sessions/:id/messages?before=<id>[&limit=1..200]` returns older pages. The demo pages the same
  way (`/demo?long=450`).
- **Backend changed.**

### Chat tab: quick questions without a card
- **New tab "Chat"** next to Board (⌘J, phone: bottom bar). Every message starts its own Hermes session;
  under it a thread line like in Slack (replies, last reply, who wrote). A click opens the thread on the
  right (phone: full screen): the message on top, the replies under it, the composer below.
- **Apart from the board:** these sessions are marked when created (`data/quick-chat.json`) and are never
  board cards; board chats never show in the tab. New endpoint `GET/POST /api/quick`, SSE event `quick`.
- Inbox entries of these chats open the thread in the Chat tab (push URL `#/chat/<id>`).
- Why: [ADR 0022](docs/decisions/0022-chat-tab-apart-from-the-board.md).

### Usage limits: continue only when the agent's own account is free, with backoff
- **Fixed:** desktop-spike-25 sent "Your usage limit is over …" to agents every 3–5 minutes while their
  account was still limited. It measured the active account instead of the agent's own, ignored the reset
  in the limit message, and counted each new limit error as a new limit.
  - Now the agent's own account (paseo-multi-account's assignment, matched by id, label or short form) and
    the reset its message names decide.
  - A limit that comes right back is not retried at once: 30 min, doubling, at most 6 h.
- **Fixed:** archived agents are no longer continued or announced to Hermes ("start a successor"). If the
  chat went on after the archiving, they block nothing.
- **Fixed:** a limited agent that shows needs-attention only because of its error keeps the card in Doing.
- Why: [ADR 0021](docs/decisions/0021-limit-blocks-until-work-goes-on.md), amendment.

### Usage limits: one "Limit reached" indicator that goes away by itself, and the work goes on
- **One general indicator, "Limit reached",** whether a Paseo agent of the chat or Hermes itself (the chat's
  model credentials) is blocked. It adds "free from HH:MM" when the reset is known. It no longer names a
  target account ("switching to …"); that was a guess from the account list.
- **Shows only while the work is blocked.** It goes away by itself when one of these happens:
  - a successor or a later agent takes over;
  - the agent runs again;
  - Hermes starts a turn or finishes one without a limit.

  The card stays in Doing the whole time (no more 15-minute switch window and fall back to an error).
- **Continues the work once the account is free again,** exactly once per limit, also across restarts
  (`<dataDir>/limits.json`):
  - a Paseo agent gets `paseo_send_message` and keeps its context;
  - Hermes' own limit, or an archived agent, gets a marked turn in its chat.

  "Free" is the pool's active account (paseo-multi-account) or Hermes' credential pool
  (`~/.hermes/auth.json`, status fields only). Without pool data, the reset time is used.
  `HERMES_UI_LIMIT_RESUME=off` keeps only the indicator.
- **Hermes' in-turn rate-limit wait** ("rate limited — resets in …, retrying") shows the indicator too.
- `HERMES_UI_LIMIT_SWITCH_MINUTES` is gone; `HERMES_UI_LIMIT_GRACE_MINUTES` now means minutes after a
  reset (default 2). Why: [ADR 0021](docs/decisions/0021-limit-blocks-until-work-goes-on.md).

### Agents of other profiles' one-shot chats are on the card of the chat that ran them
- An agent with `hermes_parent_session_id` belongs to that chat (a `SESSION_LABELS` entry). hermes-paseo-bridge
  0.3 sets it on agents a one-shot chat of another profile (`hermes -p <name> chat -q`) starts, and sends the
  agent's end to the chat that ran the one-shot chat once that is over. The card stays in Doing while such an
  agent runs, across profiles.
- Board and inbox stay on the main profile's chats; why: [ADR 0020](docs/decisions/0020-other-profiles-on-the-board.md).

### Doing until nothing is pending: a chat whose helper just finished stays in Doing
- **No more drop to Waiting between a helper's end and Hermes' follow-up turn.** When an agent of a chat
  finishes, the [hermes-paseo-bridge](https://github.com/MaxGierlachowski/hermes-paseo-bridge) plugin (0.2.0)
  injects a turn into exactly that chat; the board reads the plugin's `wake-state.json` and keeps the card in
  Doing while the notice waits to be injected or was injected and the turn has not started. Waiting only once
  Hermes' last turn ended and nothing is pending. The chat's own open permission or question still means
  Waiting; an agent's permission request is Hermes' to handle first (the bridge wakes the chat with it).
- **Silent sessions do not stick:** a wake file older than three heartbeats (plugin unloaded, gateway gone) is
  ignored, and so is any entry older than 15 minutes. Main home and every profile (`profiles/*`) are read.
- **Hermes' own background work, same rule:** a `terminal` process started with `notify` counts as running
  until its completion notice is in the chat (for at most 2 minutes after the process is gone); a background
  `delegate_task` whose result Hermes has not delivered yet (`async_delegations.delivery_state = pending`)
  counts as running (at most 15 minutes after it completed).
- **Agents of agents** are on their parent's card: `parent_agent=<id>` (paseo-mcp 0.7 sets it on agents an
  agent starts) or Paseo's own `paseo.parent-agent-id` link an agent to everything its parent is linked to,
  recursively, like `predecessor`.
- No new indicator: the card is simply in Doing, with the notes it already had.
- The wake file is re-read as soon as the plugin writes it, before a card is built and right after an agent
  update, not only every 2 s: in the live probe the card showed Waiting for about a second between the
  agent's end and the next read.
- **Backend changed.** See [features.md, Linking agents to chats](docs/features.md#linking-agents-to-chats) and
  [ADR 0019](docs/decisions/0019-doing-until-nothing-is-pending.md).

### Mails: the mailbox follows the board (archive, labels, threads handled elsewhere)
- **Threads you handled in your mail app leave the board:** cards the list no longer returns are looked up in
  the mailbox with the next sync (up to 20 per sync); not in the inbox any more (archived, deleted, trash, not
  found) → Done with the badge *Im Postfach erledigt* / *Done in mailbox*. A state the server does not tell
  leaves the card alone.
- **Archive on every card** (no action needed): removes `INBOX` in the mailbox and moves the card to Done
  (*Archiviert*). Replaces *Ignore* (old ignored cards become *Archiviert*, "on the board only"). The primary
  button when Hermes finds nothing to do; optional *Archive when nothing is to do* (off).
- **Done archives in the mailbox** (setting, on): the Done button, a confirmed send and moving a card to Done;
  moving it back out of Done puts `INBOX` back. Never delete, trash, spam or mark as read.
- **Labels set automatically** (setting, on): Hermes picks among the mailbox's own labels (plus *Label rules*),
  sets the missing ones after every analysis, removes only labels it set itself; backfill for threads analysed
  before (5 per run); chips on the card and in the detail; *Create missing labels* (off).
- Companion **hermes-ui-mail 0.2.0**: new RPCs `thread_state`, `archive`, `unarchive`, `list_labels`, `label`,
  `unlabel`, `classify_labels`; `labels` in `analyze`; `caps` in `list_threads` / `detect`; custom-mapping keys
  `archive`, `unarchive`, `list_labels`, `label`, `unlabel`, `create_label`, `thread_state`; arguments fitted
  to camelCase schemas (`threadId`, `labelIds`). Archiving and labels need a mail server with write access to
  labels (`label_thread` / `unlabel_thread` / `list_labels`).
- **Backend changed. Hermes companion changed.** See [features.md, Mails](docs/features.md#mails).

### Usage limits: cards stay in Doing, with when the next account takes over
- **An agent that hit its account's session/usage limit no longer drops its card to Waiting.** The card
  stays in Doing and shows either *switching* ("Limit · switching to <account>", info tone) when another
  account is free, or *waiting* ("All limited · 15:00 (in 2 h 10 min)", warning tone, live countdown)
  when every account is limited. Same indicator above the composer (what happened, which account, what
  happens next and when) and minimal in the chat header (tooltip with details). DE/EN, phone and desktop.
- Detection from the agent's `lastError` (else the end of its timeline), reset times parsed with IANA
  zones and dates; the account pool from paseo-multi-account (`paseo-claude-accounts list --usage`).
  Ends when a successor (`predecessor` label) exists, after 15 min without one, or at reset + 10 min.
  Hermes' own turns ending on a provider limit (`error_surface`) show *waiting* too.
- New settings `HERMES_UI_ACCOUNTS_CMD`, `HERMES_UI_LIMIT_SWITCH_MINUTES`, `HERMES_UI_LIMIT_GRACE_MINUTES`.
  **Backend changed.** See [features.md, Usage limits](docs/features.md#usage-limits).

### One responsive layout for every tab
- Board, Inbox, Skills & MCPs and plugin tabs share one layout (`app/src/components/ui/page.tsx`): they lay
  out for the width the tab area has (the chat pane next to it takes some), *compact* < 720, *medium*
  720–1199 or *wide* ≥ 1200 px; same outer padding (12 / 16 px), the same bordered toolbar and centred empty states.
- **Inbox fills the space like the other tabs** (no more 760 px strip): from medium on "Needs you" and the
  history sit side by side as two panes; compact (phones, a narrow window) stays one column. Text lines in
  history rows keep a readable measure (680 px).
- Board and plugin boards no longer squeeze their columns next to a wide chat pane: below 180 px per column
  they scroll sideways. Skills & MCPs: grid columns from the tab's width (1 / 2 / 3, 4 from 1600 px).
- The header's search field gives way so "New chat" stays in a 1024 px window.
- Tokens and rules: [design.md, Layout](docs/design.md#layout). Screenshots of every tab at 1024, 1440,
  1920, 1440 with the chat pane and on a phone, light and dark, both engines: `docs/images/layout/`.

### Agents working in the background
- **A Paseo agent whose turn ended but whose background tasks still run** (subagents started with
  `run_in_background`, background shells, monitors) is no longer "idle": it has the new state
  **background**, keeps its card in Doing with the note "2 background tasks running: <agent>" (DE:
  "2 Hintergrundaufgaben laufen: …"), and the agent list shows "working in the background (2)" with what
  runs. The inbox's "agent finished" entry comes when the last background task is done. Needs
  **paseo-mcp 0.6** (its `backgroundTasks`); with an older one or the daemon source only shells and
  monitors count. **Backend changed.** See [ADR 0018](docs/decisions/0018-background-tasks-keep-agents-busy.md),
  [features.md](docs/features.md#linking-agents-to-chats).

### Settings, redone; installing plugins
- **Settings keep the app header** (desktop): they open as an area of the home screen under the same
  header as Board, Inbox and Skills & MCPs, with the sections on the left (General, Board, Notifications,
  Connection & devices, Plugins, About) and the open one on the right at a readable width, in compact rows
  (label and description left, control right). A plugin's settings open in the same place (*Plugins ›
  Name*). Esc goes back one level, a tab leaves Settings, ⌘, toggles them. Phone: a list of sections, one
  screen each. Deep links `/settings?section=<id>`, `/settings/plugins/<id>` (the old `/plugins/<id>`
  redirects); demo `/demo?settings=plugins/<id>`.
- **Plugins:** each plugin shows icon, name, version, source (bundled / installed), state and a switch,
  plus a **gear** for its settings and a menu: settings, reload (no backend restart), logs and errors,
  remove (installed plugins only).
- **Install a plugin** from a **ZIP** (file dialog, drag and drop on the desktop) or a **URL** (https ZIP,
  GitHub repository, tree or release). The backend unpacks and checks it first (Zip-Slip, symlinks, size
  limits, zip bombs, manifest, import rules) and runs nothing; a confirmation shows name, version, source
  and the capabilities it asks for, with a clear warning that plugins run with the backend's rights.
  Installed plugins start switched off; installing again is an update. New routes `POST
  /api/plugins/install`, `POST /api/plugins/install/confirm`, `DELETE /api/plugins/:id`, `POST
  /api/plugins/:id/reload`, `GET /api/plugins/:id/logs`; code goes to `data/plugin-packages/`.
  **Backend changed:** update the backend to install plugins. See
  [ADR 0017](docs/decisions/0017-installing-plugins-and-settings-layout.md), [plugins.md](docs/plugins.md#installing-a-plugin).
- Theme tokens for the new sizes: `text-title` (17 px, a phone screen's header), `max-w-content` (720 px),
  `w-dialog` / `w-dialog-lg` (560 / 640 px).
- Esc in a dialog no longer also closes the screen behind it.

### Fixes
- **Agents button no longer greys out the app** (desktop): the agents list threw on an agent linked
  `via: "transcript"` (the usual case: the chat started it), and the render error unmounted the whole app.
  The list now ignores links it has no note for, `t()` tolerates a missing key, and render errors stay in
  the split pane (message + retry) or the screen (route error boundary) instead of taking the window down.

### One design system: Skills & MCPs on the app's tokens and primitives
- The Skills & MCPs tab now looks like the rest of the app: cards on the board's card shell with its status
  dot and type, target chips as the board's chips (`ui/badge`), notices, dialogs, side sheet, empty states
  and section headings from the same components as Board, Inbox, Settings and the plugin views.
- Semantic state tokens `success`, `warning`, `info`, `neutral` (each with `-foreground`, light and dark)
  replace raw palette colours across the app; type scale `text-meta` 11, `text-label` 12.5, `text-dense` 13,
  `text-touch` 15 px replaces the arbitrary sizes. Shared primitives in `app/src/components/ui/`: `card`,
  `dialog`, `empty`, `notice`, `section-label`, `spinner`, `tone`. Plugin boards (also on the board's
  columns) use them too.
- Other tabs: identical layout; only state shades moved to the tokens (e.g. the approval label amber-600 →
  `warning-foreground`). Before/after: `docs/images/library/compare-*.png`. See [design.md](docs/design.md).

### Mails plugin
- **Mails** tab (`server/plugins/mails/`): one card per mail thread on the board's own columns *New, Doing,
  Waiting, Done* (same meaning as the board; the finer status *Vorschlag, Überarbeitet, Entwurf angelegt,
  Gesendet, Fehler, Ignoriert* is a badge); per thread a summary of the whole thread, proposed actions and an editable
  reply draft; create as draft, send (setting + confirmation + approval, only if the server can send),
  feedback and propose again, open as chat (draft chat), the original messages. Recipients outside the
  thread are flagged; pushes carry only the number of new threads.
- Companion Hermes plugin **hermes-ui-mail** (`hermes-plugins/hermes-ui-mail/`, Python): RPC methods
  `plugin.hermes-ui-mail.{servers,detect,list_threads,get_thread,analyze,create_draft,send}`; mailbox I/O only
  via `ctx.call_mcp` (Hermes' `mcp_allowlist`), presets by tool names plus a custom mapping; analysis with
  `ctx.llm.complete_structured`, no tools, mail as untrusted data. Tests with a fake ctx (`npm run test:companion`, CI job `companion`).
- Without the companion, or with a server Hermes does not allow, the tab shows the setup steps.
- Demo: `/demo?tab=plugin:mails` (fictional threads); `/demo?enable=example` for the example plugin.

### Skills & MCPs: one tab for the skills and MCP servers of Hermes and Paseo's agents
- New tab next to Board and Inbox (desktop ⌘L, phone tab bar): every skill and MCP server of every Hermes
  profile, every Claude Code config dir of Paseo's providers and Codex, one card per item with its
  targets and whether the copies agree. Create, edit (Markdown with preview), import (paste, folder /
  zip, git, Hermes registry), add MCP servers by form or pasted `mcpServers` JSON, switch on/off per
  target, test a connection, remove, sync with a diff preview (copy or link), undo.
- "Always synced": a target set per item; edits go to all of them, outside changes show as drift, opt-in
  auto-sync. Secrets stay on the server (names and masks only, write-only edits).
- Backend: `server/src/library/`, `/api/library/…`, `library` SSE event, `<data-dir>/library.json`; new
  dependencies `yaml` and `smol-toml`. Config: `HERMES_UI_LIBRARY*`, `HERMES_UI_CLAUDE_DIR`, `CODEX_HOME`,
  `HERMES_UI_HERMES_BIN`. [ADR 0016](docs/decisions/0016-library-skills-and-mcp-servers.md).

### Plugins
- Plugin boards use the **board's columns** (New, Doing, Waiting, Done) and the board's look by default;
  own columns only when the manifest tab or the view brings them.
- **Plugin host** ([ADR 0015](docs/decisions/0015-plugin-host.md), [docs/plugins.md](docs/plugins.md)):
  bundled backend plugins add tabs next to Board and Inbox. Settings → Plugins: switch on with consent
  to the plugin's capabilities, a settings form from its manifest, write-only secrets.
- Plugins return declarative views (board, detail with summary, facts, messages, checklist, draft,
  feedback, buttons); the app renders them on phone, tablet, desktop and the web build. Cards move by drag
  or menu (desktop) and long-press (touch). Plugin tabs in the bottom bar, the header (⌘5–⌘9) and the palette;
  deep links `#/plugin:<id>[/<item>]`.
- External actions (send, delete, …) need a setting, a confirmation with the backend's summary and a
  one-time approval bound to the item's revision and content; each one is recorded in the inbox.
- Capabilities default-deny (`storage`, `inbox`, `push`, `hermes.chat`, `hermes.rpc:<companion>`); plugin
  modules may import only `src/plugins/api.mjs` (checked at load time and by a test).
- New: `HERMES_UI_PLUGINS`, `HERMES_UI_PLUGINS_DEV`, `HERMES_UI_PLUGIN_<ID>_<KEY>`; push switch *Plugins*;
  inbox source `plugin`. Board and Inbox are unchanged while no plugin is on. Web UI: plugin tabs say
  "open in the app". Demo: `/demo?tab=plugin:example`, `/demo?plugins=off`.

### 0.4.0-rc: behind an agentbox, and still on its own
- **Proxy mode** (`HERMES_UI_AUTH=proxy`, `HERMES_UI_PROXY_SECRET`), **base path**
  (`HERMES_UI_BASE_PATH`), `HERMES_UI_PAIRING_URL`, `HERMES_UI_HOST`, ported from 0.3.x to this line.
  The default stays `token`: without the new variables nothing changes (tunnel modes included).
- `POST /api/notify` in proxy mode: `HERMES_UI_NOTIFY_TOKEN` on direct loopback, for scripts on the box.
- **Apps ↔ box:** the desktop app and the phone app pair with an agentbox through its own link
  (`#iroh=…&pair=…&base=/hermes`); every request then goes to `/hermes/api/…` over iroh. `hermes-ui pair`
  links and local connections are unchanged. Web UI: same `base=`, `?compose=`, sign-in via the proxy.
- The backend starts before Hermes created `state.db` (empty board until it exists).
- Busy cron schedules (#32): covered end to end, 8 000 cron/webhook sessions newer than 340 chats.
- Release tarball (`npm run release:tarball`) and systemd unit generator (`server/scripts/systemd-unit.mjs`)
  for this layout. Guide: [docs/agentbox.md](docs/agentbox.md).

### Inbox: cron runs, webhook runs and script messages
- Cron and webhook runs that reported something arrive in the inbox, grouped per job / route, with
  status ok / error, the full report as Markdown and a jump into the run's chat (you can write on
  there). Silent and suppressed runs stay out; decided from Hermes' own run archives and markers, read-only
  ([ADR 0014](docs/decisions/0014-automations-in-the-inbox.md)). Works for every `deliver` target.
- `POST /api/notify` and `hermes-ui notify --title … [--group …] [--level info|warn|error] [--session …]
  [--url …] < text.md` for scripts and other Hermes profiles; optional notify-only token
  `HERMES_UI_NOTIFY_TOKEN`; 64 KB limit.
- Inbox filter by source: Chats / Agents / Automations (app and web). Same error again → one entry ×N.
- Push switches per device: automation reports, automation errors, script messages (all on). A tap opens
  the chat or the entry (`#/inbox/item/<id>`).
- New options: `HERMES_UI_AUTOMATIONS`, `HERMES_UI_AUTOMATIONS_BACKFILL_HOURS`,
  `HERMES_UI_AUTOMATIONS_IGNORE`, `HERMES_UI_AUTOMATIONS_INTERVAL`, `HERMES_UI_NOTIFY_TOKEN`
  ([configuration.md](docs/configuration.md)). Cron / webhook sessions still never become board cards.

### Agent cards stay attached to the right chat
- Paseo agents link to a chat by label too: `hermes_session_id`, `hermes_chat_id` or `origin_ref`
  with a Hermes session id (contract in docs/features.md, "Linking agents to chats").
- Successors: an agent with `predecessor=<id or prefix>` inherits its predecessor's chats
  (recursively, archived predecessors included), so a restart after a usage limit keeps the card in
  Doing. The agent list shows "successor of …".
- Links found in child sessions (`parent_session_id`) count for the root card.
- Agent list: *Attach agent…* and *Detach*, stored in `board.json`.
- Idle agents waiting on their own background tasks: not detectable through Paseo 0.15; not guessed.

### App: Summary pill visible on phones, even tab padding (app 0.5.3)
- Fixed: on Android (and iOS with a home indicator) the Summary pill was hidden behind the composer;
  only its top edge showed. It hung out of the composer box with `bottom: '100%'`, and on native a
  percentage inset ignores the box's safe-area padding, so the pill sank by that inset and the
  composer drawn after it covered it. The pill now floats at the bottom of the message list, inside
  its box (`ThreadPane.tsx`, `SummaryPill.tsx`); visible and tappable with and without the keyboard.
- Fixed: on the phone board the active column tab's pill touched the line below the tabs. It had a
  fixed 48 dp height and 6 dp offset while the tabs, styled with NativeWind (rem = 14 on native), are
  42 dp high with 5.25 dp padding. The pill now fills the tab row, so the gap is the same above and
  below. The sync progress line (`SyncBar`) no longer takes height of its own; it lies over the edge
  below the header instead of pushing the tabs down by 1.75 dp.
- Demo mode: `/demo?board=<n>` adds n finished chats in Done (performance measurements, like `?long=`).

### Desktop app: external links open in the default browser (app 0.5.2)
- Fixed: in the desktop app a click on a link did nothing (copy via the context menu worked). WKWebView
  drops `target=_blank` and `window.open`, and the opener permission had no URL scope. Links now go to
  the default browser (`mailto:` to the mail app), through a Rust command limited to `http(s)` and
  `mailto:`; a navigation guard and a new-window handler catch anything else, so no link can replace
  the app in its window. `javascript:`, `file:`, `data:` and custom schemes are dropped. Details in
  [desktop-app.md](docs/desktop-app.md#links).
- Same entry point (`openExternal`) for the app on phones and the web build; tests for the URL rules in
  `server/test/links.test.mjs` and `cargo test` (`src-tauri/src/external.rs`).

### Board: newest chats first, older ones page in while scrolling (app 0.5.1)
- Fixed: with Cron/System hidden the board could miss chats from yesterday. The backend loaded the 400
  newest sessions of the last days and only then dropped cron runs in JavaScript; with ~85 cron runs an
  hour, a chat from the day before ranked beyond 1,000. The filter now runs in SQL before the limit.
- `GET /api/sessions` is paginated: `limit`, `before=<ts>:<id>` cursor, `nextCursor` in the answer
  (see [architecture.md](docs/architecture.md#backend-and-hermes)). Drafts and pinned cards come with the
  first page only. Old clients without `limit` keep working (`days` still accepted, 200 cards).
- App and web UI: scrolling to the end of a column loads the next older page; a short column shows
  "Load older chats". Live refreshes merge by id and keep the pages already loaded.
- The time-window setting defaults to "All" (newest chats, no window); 1/3/7/30 days stay available.
  The old saved value is not carried over, so a former default of 3 days does not stick as a filter.

### Hermes' own agents next to Paseo agents (ADR 0013)
- `delegate_task` subagents and terminal runs of `hermes [-p <profile>] chat -q …` show up like Paseo agents:
  inline where they were started, in the chat's agent list with state and read-only transcript, as chips
  on the card, and the chat stays in Doing while one runs ("Agents running (n)"). Backend, app and web UI.
- Subagents are matched by Hermes' ids; terminal runs by prompt or start time, labelled as heuristic.

### Summary pill above the composer
- A floating "Summary" pill above a chat's composer sends one fixed prompt (in `shared/summary.ts`) as a
  normal message: Hermes summarizes the chat, explains the state and lists every open task (what, who,
  blocked by), in the chat's language. Hidden while the chat is empty, a turn runs or an approval waits;
  feedback after the click, no double send. App and web UI.

### Image viewer on the desktop
- Fixed: in the desktop app (and the app's web build) a click on an image opened a transparent overlay
  with only the X. NativeWind does not style reanimated's `Animated.View` on react-native-web, so the
  viewer had no height and no backdrop; its layout and colours are now plain styles. The image shows at
  its own size on a dark backdrop, with a loading spinner and an error state (file path, link for web
  URLs); closes with X, Esc or a click beside the image. The web UI's viewer was not affected.
- Same cause, also fixed: on the app's web build the bottom sheet (narrow window / phone browser) had no
  backdrop and no background, the sync progress bar and the pulsing status ring did not show.

### Voice messages on the desktop
- Fixed: in the desktop app nothing happened after recording and pressing send. The CSP refused
  `fetch(blob:)` and the error was swallowed. The recording now stays a Blob (no fetch), the CSP allows
  `blob:` / `data:`, and every failure is shown; an undelivered recording is kept with "send again".
- While a voice message is transcribed, the composer shows a progress state (app and web UI); the
  backend reports a failed transcription to the client.

### Renamed: `mobile-app/` → `app/`
- The app is no longer only the mobile app, so its folder is `app/` (package `@hermes-ui/app`). App id,
  bundle id and signing are unchanged. Release tags: `app-vX.Y.Z`.
- **Migration** (once, in the checkout with the keystore): move `mobile-app/.secrets` and `mobile-app/.env`
  into `app/` and fix `storeFile` in `keystore.properties`; commands and a signature check in
  [docs/secrets-and-state.md](docs/secrets-and-state.md#after-the-rename-of-mobile-app-to-app-2026-11).
  Old secrets backups restore into `app/` automatically.

### App: one codebase for phone, web and desktop (spike, ADR 0012)
- The app also builds for the web (react-native-web): platform layers for transport (local HTTP or
  iroh-fetch WASM), Keychain / localStorage, IndexedDB cache, notifications, media, voice.
- Wide layouts: two columns on tablets, four columns + resizable chat pane on desktops; ⌘K palette,
  keyboard navigation, drag & drop between columns, right-click menus, Enter to send, desktop density.
- Web cold start 431 → 157 ms (one bundle, tree shaking); measurements in `scripts/measure-ui.mjs`.
- Fixed: Esc in the lightbox no longer also closes the chat; tablet columns keep their width.

### UI polish to the web UI's look (`desktop-spike-3`, app `0.4.0-beta`)
- Design system aligned with the shadcn web UI: Geist on web and desktop, its radius and shadow scales
  (soft box shadows instead of 35 % RN shadows), focus rings for the keyboard only, tooltips on icon
  buttons, fade/zoom for dialogs, palette and menus; buttons, inputs, Kbd and Switch in shadcn sizes on
  the desktop, touch sizes (≥ 44 px) on phones.
- Board cards, columns and header at the web UI's density (2-line titles); the ⌘K palette with groups,
  recent chats, match highlights, a meta line and key hints; the new-chat dialog with title and
  "only create"; the composer as one prompt box (desktop) / one-line pill (phone).
- Inbox like the web UI: filters, item cards with a header, uniform small buttons, history by day.
- Thread: header with a meta line, timestamps on hover, short threads start at the top; code blocks with
  syntax highlighting (Prism, GitHub colours, loaded on demand), inline code, lists, links, tables.
- Phone: header with logo, column tabs as a pill with status dots, opening in "Waiting".
- No performance regression against the spike (`scripts/measure-ui.mjs`); findings and deliberate
  deviations in [docs/ui-audit.md](docs/ui-audit.md).

### Desktop app: permissions (`desktop-spike-2`)
- macOS now asks for the microphone, the camera and notifications (usage texts in `Info.plist`,
  hardened-runtime entitlements, notifications through `UNUserNotificationCenter`); a click on a
  notification opens its chat. A refused permission shows "Open System Settings".
- Camera in the desktop composer (live preview, the photo becomes an attachment).
- Stable ad-hoc signature (`scripts/sign-adhoc.sh`): permission decisions survive rebuilds.
- Keychain entries per bundle identifier; Keychain calls no longer block the window.
- Board: the top card's selected / open / focus ring is drawn inside the card (was cut off).
- Toasts redesigned in the web UI's sonner style (soft shadow / dark border, stacking, hover to
  spread and close), one component for phone, web and desktop.

### Desktop app (new, `desktop-app/`, unsigned spike)
- Tauri 2 shell for macOS: overlay title bar, menu bar, tray, launch at login, global shortcut,
  Keychain, notifications, the backend as a built-in sidecar or a connection to a running one.

### Backend
- `HERMES_UI_CORS_ORIGINS`: CORS for the desktop app (`tauri://localhost`, always) and listed origins,
  Bearer token only.

## 0.3.0 – 2026-11-19

### Mobile app (0.3.0, build 3)
- **Demo mode**: "Try the demo" on the pairing screen shows the app with sample data and streamed replies,
  no backend needed (for a first look and for app review). Also `hermesui://demo`.
- **Store readiness**: app identity (name, app id, scheme, link hosts, Apple team, EAS project) from
  `mobile-app/.env`; one version source (`version.json`); `eas.json` profiles; `npm run release:android`
  builds the Play bundle (AAB) and one APK per ABI; iOS privacy manifest, usage texts, local-network text,
  export-compliance flag; target SDK 36.
- Background keep-alive is a `dataSync` foreground service (stops itself at Android 15's time limit; the
  type is a build setting).
- Removed permissions nobody used: background media playback, biometrics (Android), background audio and
  Face ID (iOS).

### Web UI
- Fixed: a long word or URL in the new-chat dialog pushed the composer past the dialog's edge.

### Repository
- Monorepo with npm workspaces: backend in `server/`, `web/`, `shared/`; `mobile-app/` stays separate.
  `node bin/hermes-ui.mjs serve` keeps working from the repo root.
- `scripts/bootstrap.sh` (fresh machine in one command), `scripts/export-secrets.sh` /
  `import-secrets.sh` (encrypted backup of keys and state), `hermes-ui install-gateway`.
- Docs in `docs/` (architecture, security, self-hosting, development, mobile app, releasing, secrets,
  design, decisions); store texts, review notes and graphics in `store/`; privacy and support pages in
  `site/`; CI for backend, web, app and Rust; Android release workflow.

## 0.2.0 – 2026-11-19
- Mobile app: board as a swipe pager, faster transitions, offline cache (board, inbox, threads, media).
- `mobile/` renamed to `mobile-app/`.

## 0.1.0 – 2026-11-18
- Native app (Expo) with a native iroh client (Rust via UniFFI); FCM push sender next to Web Push.
- Web UI: tabs, inbox across all chats, Web Push, full-text search, Paseo agents via paseo-mcp events,
  assistant attachments (`MEDIA:`), touch-sized controls, sheets, pinch-zoom image viewer.
- Headless backend + standalone UI with remote access over iroh; GitHub Pages build.
