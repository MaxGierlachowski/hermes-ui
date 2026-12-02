# Features

What the board, the thread panel, the inbox and the Skills & MCPs library do, in detail. The mobile app: [app.md](app.md).


- **Board:** drag & drop (dnd-kit). On a phone it switches to tabs per column.
- **Column rules:**
  - Doing: Hermes is running a turn, or an agent the session started is still running: a Paseo agent ("Paseo running (n)"), a Paseo agent whose turn ended but whose background tasks still run ("2 background tasks running", see [below](#linking-agents-to-chats)) or one of Hermes' own subagents / terminal runs ("Agents running (n)").
  - Doing also while an agent of the chat hit a **usage limit** and is being moved to another account, or waits for the next free one ([Usage limits](#usage-limits)).
  - Waiting: the turn has finished and nothing of the session runs any more, or there is an open approval or clarify prompt.
  - Done: **only you** set it, and it sticks until you write in that session again.
  - Finished cron, webhook and one-shot runs go to Done; they are visible behind the "Cron/system" filter.
  - The board shows the newest chats first (50 per page plus pinned cards); scrolling to the end of a column loads older ones. Cron and system runs are filtered out before the page is cut, so they never crowd out real chats. An optional time window (1/3/7/30 days) narrows it further.
- **Thread panel:**
  - Full transcript with tool calls (collapsible) and images, live streaming, stop button.
  - Composer with text, images (paste or drag & drop) and voice messages. Voice is recorded with MediaRecorder and transcribed by Hermes' own STT.
  - **Summary pill:** a small floating "Summary" pill sits right above the composer. A click sends one fixed prompt as an ordinary message into that chat (the composer's own send path, no special route): Hermes summarizes the chat, explains what was decided or done and why, and lists every open task with what, who and what blocks it, answering in the chat's language and without starting new work. The pill is hidden while the chat is empty, while Hermes works on a turn or waits for an approval / answer, and for drafts; after a click it shows "Requesting summary …" and then "Summary requested", and a second click in that time sends nothing. The prompt text lives in one place, `shared/summary.ts` (app and web UI).
  - While a voice message is transcribed and sent, the composer shows "Transcribing voice message …" with an indeterminate bar, the recording's length and the seconds waited (Hermes' STT reports no progress). A recording that could not be sent stays in the composer with *send again* / *discard*; a failed transcription is reported (the message then goes out as an audio file). Nothing about a voice message fails silently.
- **Approvals and questions:** shown on the card and inline in the thread.
  - Approval: approve with the options Hermes offers (once / session / always) or deny.
  - Clarify: answer with buttons, multi-select or free text, or skip. A countdown shows when Hermes gives a time limit.
- **Hermes' own agents (read-only):** subagents a chat starts with `delegate_task` and Hermes runs started through the terminal tool (`hermes [-p <profile>] chat -q …`) appear exactly like Paseo agents: inline after the message that started them, in the chat's agent list with state and full transcript, as chips on the card, and they keep the chat in Doing while they run.
  - Subagents are tied to the chat by Hermes' own ids (`parent_session_id`, subagent id). Terminal runs carry no parent id in Hermes; they are matched by prompt or start time and labelled "matched by prompt / start time (heuristic)".
  - State comes from Hermes' data: the child session ended, the delegation record, the exit code in Hermes' "process complete" notice, and whether the run's process is still alive. Details: [decisions/0013](decisions/0013-hermes-child-agents.md).
- **Paseo agents (optional; read-only except answering permissions from the inbox):**
  - The board finds a session's agents from the session's own `paseo_*` tool calls and shows them as chips with their live state. Agent labels, successors and a manual attach add more: see [Linking agents to chats](#linking-agents-to-chats).
  - The live state comes from [paseo-mcp](https://github.com/MaxGierlachowski/paseo-mcp) events (≥ 0.4.0): a subscription to the `paseo://agents` resource, with no polling. A direct daemon connection is the fallback. When the daemon is reachable it also provides richer transcripts and the app deep link.
  - The "Paseo agents" tab lists them; a transcript view shows each one read-only, updating live while the agent runs.
  - A deep link (`paseo://h/<server>/agent/<id>`) opens the agent in the Paseo app.
  - Images that agents reference by local path (`file:///…`, `/Users/…`) are served read-only by `/api/file`: image types only, only below the allowed roots (see `HERMES_UI_IMAGE_ROOTS`), checked on the real path. Missing files show a placeholder; a click opens a lightbox.
  - Files Hermes attaches to a reply with `MEDIA:<path>` (what Slack shows as attachments) appear under the message: images, audio players, other files by name. Only exactly those referenced files become readable, the tags never show up in the text, not even while streaming.
- **Tabs:** Board, Inbox, [Skills & MCPs](#skills--mcps-the-library) (app: ⌘B / ⌘I / ⌘L) and the tabs of switched-on [plugins](#plugins), in the header on a desktop and as a bottom tab bar on a phone. The tab is part of the URL (`#/board`, `#/inbox`, `#/inbox/<session>`, `#/inbox/item/<entry>`), so a reload or a link keeps it. `g b` / `g i` switch.
- **Inbox (across all chats):**
  - *Needs you:* every open Hermes approval and clarify question of every followed session, answerable in place with the same controls and countdown as in the thread, and every Paseo agent with a pending permission (agent, tool, command or description), answerable with Allow / Deny via paseo-mcp's `paseo_respond_permission`. Each entry names its chat and links to the thread.
  - *History:* requests and how they were answered (here, elsewhere, expired), finished chats, errors, Paseo agents that finished, failed or hit a usage limit, and automations (below). Read/unread, "mark all read", filters by kind and by source (Chats / Agents / Automations), grouped by day. Stored in `<data-dir>/inbox.json` (30 days / 1000 entries by default).
  - *Automations:* cron runs, webhook runs and script messages that reported something, one group per job, route or notify group (unread count, newest first, ok / error). An entry shows title, one-line text, time and status; expanded, the full report as Markdown. With a chat (agent cron runs, webhook runs, notify with `sessionId`) *Open chat* opens it, and you can write on there; script runs without a chat only expand. See [Automations in the inbox](#automations-in-the-inbox).
  - A Hermes chat counts as *done* only when Hermes' turn is over **and** none of the Paseo agents it started or steers is still running or waiting for a permission (the same rule as the columns). A Paseo agent finishing is its own entry.
- **In-app notifications:** toasts for new requests and finished chats while the app is visible (a click opens the thread or the inbox), a badge on the Inbox tab and on the app icon (Badging API where available).
- **Push notifications (Web Push, see below).**
- **Search (⌘K, `/` or the search field):** full text over the titles and content of all chats, using Hermes' own FTS5 index (`messages_fts`, read-only; user and Hermes messages, no tool output). Results show title, source, column, last activity, message and Paseo-agent counts and a snippet with the hit marked; Enter opens the thread at the matching message. Archived chats on request. Also: new chat (N), theme, language, cron/system filter, remote access.
- **Light and dark mode**, English and German, a mobile layout, and installable as a PWA.
- **Phones and tablets:** every control is at least 44 × 44 px to hit (Apple HIG; checked by a test), fields use 16 px text so iOS does not zoom in, and nothing changes for a mouse.
  - The thread opens as a bottom sheet: drag it down to close. The composer is one row (attach · text · one round button that is the mic, send, or stop), Enter makes a new line, and it stays above the keyboard on iOS too.
  - Board: column tabs, swipe sideways to switch columns, long-press a card to move it. Column choice, new chat, notifications and remote access open as bottom sheets; search is full screen.
  - Images (thread, attachments, Paseo transcripts) open full screen: pinch or double-tap to zoom the image only (the app itself never zooms), drag to pan, swipe down to close.
- **Image viewer in the app (phone, web, desktop):** the image is shown at its own size (at most the window) on a dark backdrop, with a spinner while it loads; pinch or double-tap zooms, the X, Esc / back or a click beside the image closes it. An image that does not load shows "The image could not be loaded" with its file path (never the access token) and, for plain web URLs, a link to open it.

## Linking agents to chats

A card counts every Paseo agent that belongs to its chat's work: while one runs, the card stays in Doing; while one waits for a permission, the card waits. An agent belongs to a chat in five ways, all at once:

1. **Transcript (automatic):** the chat itself created, steered or watched the agent: `paseo_*` tool calls through paseo-mcp, or the `paseo` CLI and scripts in the terminal tool.
2. **Labels (set by whoever starts the agent):** an agent label whose value is a Hermes session id links the agent to that chat as *started* (it keeps the card in Doing). Any of these keys works:

   | Label | Value |
   |---|---|
   | `hermes_session_id` | the Hermes session id (e.g. `20261123_101500_1a2b3c4d`) |
   | `hermes_chat_id` | the same, for orchestrators that call it a chat |
   | `origin_ref` | the same, for orchestrators that already set an origin reference |

   Only values that are a session in Hermes' `state.db` count; anything else (a Slack thread id, a ticket number) is ignored. Set the label when creating the agent, for example `paseo run --label hermes_session_id=<id> …`, or `labels: { hermes_session_id: '<id>' }` in a daemon client's `agents.create`. Skills, crons and webhooks that start work for an existing chat should always set it.
3. **Successors:** an agent with the label `predecessor=<agent id>` (the full id or a unique prefix of at least 6 hex characters, like `paseo ls` prints) inherits every chat link of that predecessor, with the predecessor's relation (*started* / *steered* / *watched*). Chains of restarts work (the predecessor's own `predecessor` is followed, cycles end the chain), and an archived predecessor still passes its links on. Use it when an agent is restarted on another account after a usage limit, or continued by another Hermes run. The agent list shows "successor of …" under the new agent; the archived one sits in the archived group.
4. **Agents of agents:** an agent with `parent_agent=<agent id>` (full id or a unique prefix) or Paseo's own `paseo.parent-agent-id` belongs to every chat its parent belongs to (label, transcript, successor, by hand, its own parent), with the parent's relation. [paseo-mcp](https://github.com/MaxGierlachowski/paseo-mcp) 0.7 sets `parent_agent` (and copies the parent's `origin_ref` / `hermes_*` labels) on every agent an agent starts through it. A parent that is archived still passes its links on.
5. **One-shot chats of other profiles:** an agent with `hermes_parent_session_id=<session id>` belongs to that chat. [hermes-paseo-bridge](https://github.com/MaxGierlachowski/hermes-paseo-bridge) 0.3 sets it on agents started by a one-shot chat of another profile (`hermes -p <name> chat -q …`) that this chat ran through the `terminal` tool. The bridge also sends the agent's end to this chat once the one-shot chat is over. The one-shot chat itself is an agent chip on the card already. Cards are only built for the main profile's chats: [ADR 0020](decisions/0020-other-profiles-on-the-board.md).
6. **By hand:** the agent list of a card has *Attach agent…* (running and idle agents of the daemon) and, on every Paseo agent, *Detach* (the unlink icon). Both are stored in `<data-dir>/board.json` (`attached`, `detached`) like manual column moves. A detached agent stays off that card whatever its labels or the transcript say, until it is attached again. Nothing is sent to Paseo or the agent.

**Doing until nothing is pending:** a card is in **Waiting** only once Hermes' last turn ended **and** nothing of the chat's work is still on its way. Pending means: a linked agent (or an agent of that agent) runs or works in the background; one of Hermes' own children runs (subagent, terminal run, background process); or a follow-up turn is on its way:

- *Agent updates:* when an agent finishes, the [hermes-paseo-bridge](https://github.com/MaxGierlachowski/hermes-paseo-bridge) plugin (0.2.0) injects a turn with the result into exactly this chat. It publishes which chats wait for such a turn in `<HERMES_HOME>/plugin-data/hermes-paseo-bridge/wake-state.json` (and `profiles/<p>/plugin-data/…`): `pending` events not yet handed to Hermes, and `injected_at`, the moment Hermes accepted the turn. The card stays in Doing while `pending > 0` or `injected_at` is newer than the chat's last activity; once the turn is queued or runs, the chat's own state carries on. The file is re-read as soon as the plugin writes it (and at least every 2 seconds), and ignored when older than three heartbeats (`heartbeat_seconds`, 30 s: plugin unloaded, gateway gone); entries older than 15 minutes are ignored too.
- *Background processes:* a `terminal` call with `background: true` and `notify` (Hermes starts a turn when the process ends) counts as running until its completion notice is in the chat, for at most 2 minutes after the process is gone.
- *Background subagents:* a `delegate_task` child whose result Hermes has not delivered yet (`async_delegations.delivery_state = 'pending'`) counts as running, for at most 15 minutes after it completed.

The chat's own open permission or question still means Waiting. An agent's permission request is first Hermes' to answer (the bridge wakes the chat with it), so while that wake is on its way the card stays in Doing. There is no extra indicator: the card is in Doing with the notes it already had. Details: [ADR 0019](decisions/0019-doing-until-nothing-is-pending.md).

**Continued chats:** links to a child session (`parent_session_id`: a delegate_task subagent, or a chat Hermes continues in a new session row) count for the root session, the one the board shows as a card. A label may name either.

**Background tasks:** an agent can end its turn while work it started keeps running: a subagent started
with `run_in_background`, a background shell, a monitor on a command's output. Paseo then reports the
agent as `idle` (or finished), but it is not done; it continues when that work reports back. Paseo tracks
this work itself (its background-work inventory and its subagent track) and paseo-mcp (0.6 and later)
joins both into `backgroundTasks` per agent. Such an agent has the state **background** ("working in the
background (2)" in the agent list, with what runs: "Subagent: …", "Shell: …"), counts as busy like a
running one, and keeps the card in Doing with the note "2 background tasks running: <agent>" (mixed
with agents in their turn the note counts agents, as before). The inbox's "agent finished" entry comes
when the last background task is done, not when the turn before it ended.

- The count comes from Paseo, not from the agent's text. Agents without a live provider process have
  none (nothing can run in the background without one).
- paseo-mcp stops counting a task that showed no activity for 3 hours (`backgroundTasks.staleAfterHours`
  in its config, or `PASEO_MCP_BACKGROUND_STALE_HOURS`), e.g. a dev server left running, or a subagent
  whose end was never reported.
- With an older paseo-mcp, or in the daemon source mode (`HERMES_UI_PASEO_SOURCE=daemon`), only background
  shells and monitors count (Paseo's `backgroundWork` on the agent); background subagents need paseo-mcp.
- Details: [ADR 0018](decisions/0018-background-tasks-keep-agents-busy.md).

## Usage limits

When a chat's agent runs into its account's session/usage limit, the chat is not done and does not need
you: the work moves to another account (an orchestrator, a cron or you start a successor with
`predecessor=<old id>`), or waits until the next account is free. The card stays in **Doing** with an
indicator instead of falling to Waiting (an open permission or question still wins: Waiting).

| State | When | Card | Chat (above the composer) | Header |
|---|---|---|---|---|
| **switching** (info tone, ⇄) | limit hit, another account is free | "Limit · switching to <account>" | "Limit reached, switching to <account>" + what happened, on which account | ⇄ "Switching", details in the tooltip |
| **waiting** (warning tone, ⌛) | limit hit, every account is limited | "All limited · 15:00 (in 2 h 10 min)", live countdown | "All accounts limited, takes over at 15:00 (in …)" | ⌛ "15:00" |

Detection (server, `server/src/agent-limit.mjs`, pure and tested in `server/test/agent-limit.test.mjs`):
- **Paseo agents:** an agent of the chat (started or steered, archived ones included) that stopped
  (`error`, `needs-attention`, `archived`) with a usage-limit text in `lastError`; if `lastError` does not
  say it, the last few timeline items (error/notice/assistant, short ones only). Only the sentence naming
  the limit is kept and shown. Context-window or token limits are not usage limits.
- **Reset time** from the message: "resets 3pm (Europe/Vienna)", "resets Dec 2, 9am (Europe/Berlin)",
  "resets at 15:00", ISO times, "try again in 2h 30m", Claude Code's "limit reached|<epoch>". A time
  without a date is the next such time; without a zone, the server's local zone. DST aware.
- **Account pool:** `paseo-claude-accounts list --usage` (paseo-multi-account; JSON, its daemon caches
  usage for 2 minutes), run at most once a minute and only while a card shows a limit. An account is
  limited while a usage window is at 100 %, free again at the latest reset among its full windows;
  accounts whose login fails count as neither. The agent's account comes from its `account` label, else
  from `$PASEO_HOME/claude-accounts.json`. Without the CLI the state comes from the message alone:
  switching first, then waiting for the reset the message names.
- **Ends** when a successor (`predecessor` label) of the limited agent exists, after the switch timeout
  without one (default 15 min; then a plain error again, unless the message names a reset still ahead),
  or at the reset + grace (default 10 min) when waiting. The gap between an archived limited agent and
  its successor is covered: archived predecessors count.
- **Hermes' own chats:** Hermes rotates within its credential pool by itself and the UI gets no event for
  a rotation; a turn that still ends on a limit (`message.complete` with `error_surface.code`
  `rate_limit` / `usage_window` or a usage limit, `resets_at`) means no credential is free: the card
  shows *waiting* ("Hermes is limited, free again at …") until the reset + grace or a new turn starts.
  Billing errors (credits used up) stay plain errors.

Config: `HERMES_UI_ACCOUNTS_CMD` (default `paseo-claude-accounts` if on PATH; a path to its `.mjs` works,
`off` = message only), `HERMES_UI_LIMIT_SWITCH_MINUTES` (15), `HERMES_UI_LIMIT_GRACE_MINUTES` (10).
The inbox's "Paseo agent hit a usage limit" notification is unchanged. Hermes UI does not restart agents
itself. Demo: `/demo?limits=1`; UI test `app/e2e/limit-indicator.spec.ts`; screenshots (both engines, light/dark, desktop/phone): `docs/images/limits/`.

## Push notifications

Standard Web Push with VAPID. The backend generates its key pair on first start (`<data-dir>/vapid.json`, never part of the repo) and sends outgoing HTTPS requests to whatever push service the browser uses (Apple, Google, Mozilla). No server of your own and no inbound port is needed, also not in iroh mode.

- **Enable** in Inbox → bell icon (or ⌘K → Notifications). Browsers only ask for permission after a click.
- **iPhone / iPad:** push works only in the app added to the Home Screen (iOS / iPadOS 16.4 or later): Safari → Share → *Add to Home Screen*, open it from there, then enable. The settings dialog explains this when it runs in plain Safari.
- **Per device:** which kinds push (approvals and questions, done, errors and limits, Paseo agents at all, automation reports, automation errors, script messages), optional quiet hours (in the device's time zone) and "don't push while the app is open and visible" (the UI reports its visibility; then only the in-app toast appears).
- **Payload:** only the chat title and the kind ("Approval needed", "Done", "Error"); automations: the job / group name and the entry's one-line title. A click opens the thread or the inbox. On browsers with reliable notification actions (not Apple's push service) Hermes approvals get *Allow …* / *Deny …*; these open the app with a confirmation dialog and never answer by themselves.
- **Lifecycle:** subscriptions belong to a paired device and are deleted when it is unpaired or signs out; subscriptions the push service reports as gone (404/410) are removed.
- **Service worker:** `web/public/sw.js` is the one worker for the UI's scope. It imports iroh-fetch's `iroh-sw.js` (media over iroh) and adds the `push` and `notificationclick` handlers.

## Automations in the inbox

Hermes' cron jobs, webhook runs and your own scripts report into the inbox instead of a chat channel.
Decision and details: [ADR 0014](decisions/0014-automations-in-the-inbox.md).

- **Cron:** every run of every job, whatever its `deliver` target (also `deliver: local`), from the run
  archives Hermes writes to `$HERMES_HOME/cron/output/<job>/<time>.md` (read-only). Only runs that
  reported something: silent (`[SILENT]`), suppressed (`no_change`, wake gate off) and empty runs stay out.
  Failures (`script failed`, `BLOCKED (configuration)`, an exception, the `[CRON_FAILURE]` marker,
  a one-shot dropped before it fired) are entries with status *error*; the same error again only
  counts up (×N) on the newest entry of its group. Agent runs link to their chat; no-agent scripts have none.
- **Webhook:** every webhook run whose final reply is not `[SILENT]`, grouped by route (`webhook/<route>`),
  linked to its chat.
- **Scripts and other Hermes profiles:** `POST /api/notify` or the CLI:

  ```sh
  df -h /data | hermes-ui notify --title "Disk almost full" --group disk-alert --level warn
  hermes-ui notify --title "Deploy done" --group deploy --text "**v1.4.2** is live" --url https://example.com/releases/1.4.2
  curl -sS -X POST http://127.0.0.1:8787/api/notify -H "Authorization: Bearer $HERMES_UI_NOTIFY_TOKEN" \
    -H 'Content-Type: application/json' -d '{"title":"Backup failed","group":"backup-check","level":"error","text":"exit 2"}'
  ```

  Fields: `title` (required, ≤ 200), `text` (Markdown, ≤ 8000), `group` (default `notify`), `level`
  (`info` | `warn` | `error`; error counts as a failure), `sessionId` (a chat to open), `url` (http/https
  link). Bodies over 64 KB are refused (413), no token 401. Auth: the board token or
  `HERMES_UI_NOTIFY_TOKEN`, which may call nothing else.
- **Chat jump:** cron and webhook sessions can be continued; Hermes' gateway reopens them with the first
  new prompt. They still never appear as board cards.
- **Start:** the first start begins at "now" (`HERMES_UI_AUTOMATIONS_BACKFILL_HOURS` reaches back);
  restarts continue where the last scan stopped, without duplicates. Noisy jobs or routes:
  `HERMES_UI_AUTOMATIONS_IGNORE`. All options: [configuration.md](configuration.md).
- **Push:** *Automations: reports*, *Automations: errors* and *Script messages* per device (all on by
  default). Title = job / route / group, text = the entry's one-line title; a tap opens the chat, or the
  entry in the inbox.

## Skills & MCPs (the library)

A third tab next to Board and Inbox (desktop and phone; ⌘L, `/` focuses its search) manages the skills
and MCP servers of Hermes and of the agents Paseo starts, like Claude's settings for skills and
connectors. Decision and details: [ADR 0016](decisions/0016-library-skills-and-mcp-servers.md).

- **Targets** are found on their own: the Hermes home and every profile, `~/.claude` plus the Claude
  config dir of every Paseo provider that extends `claude` (multi-account setups; disabled providers
  appear as optional targets), and Codex when `~/.codex` exists. More: `HERMES_UI_LIBRARY_TARGETS`
  ([configuration.md](configuration.md#library-skills--mcps)).
- **One card per skill or server** with the targets it is on (amber = a different version, struck
  through = off), a status dot when its copies disagree, and a switch for all of them. Segmented
  control *Skills | MCP servers*, search, filters by target, *out of sync* and on / off. Grid on wide
  screens, a list on phones.
- **Details** (side sheet; full screen on a phone): one row per target with its state (in sync /
  differs / missing / off), an on/off switch and *Add*; *Always keep in sync* (the item's target set,
  edits go to all of them) and *Take over outside changes* (auto-sync, off by default); the SKILL.md
  rendered with its files, or the server's command / URL with env and header **names** (values are
  never shown); *Test connection* (starts the server once, only on a click) with its tool list; and a
  danger zone that lists the targets before removing.
- **Skills:** create (SKILL.md template, frontmatter checked while typing), edit SKILL.md and its
  supporting files with a Markdown preview, import (paste, a folder or `.zip`, a public git repository,
  Hermes' registry), remove, switch on/off per target, sync as a copy (default) or a link. Linked
  skill folders stay links; edits go to their target.
- **MCP servers:** add with a form (stdio: command, args, env; HTTP / SSE: URL, headers) or by pasting
  the `mcpServers` JSON most READMEs show (Hermes YAML and Codex TOML work too; several servers at
  once), edit, remove, switch on/off per target, test, sync. Each target gets the server in its own
  format. Secret values are write-only: stored ones show as "set" and stay unless replaced.
- **Drift:** copies that differ, or an item missing from a target of its set, are flagged. *Sync …*
  picks the copy that wins, the targets, copy or link, and shows per target what happens with a diff
  before anything is written. Changes made outside (an agent writing a skill, a hand edit) appear
  within ~10 s and are never overwritten silently.
- **Undo:** every action ends in a toast with *Undo* (15 minutes): files come back from their `.bak`,
  removed skill folders from Hermes UI's trash.
- **Applies to new chats:** MCP changes take effect in new Hermes chats and newly started agents.
- **Demo:** `/demo?tab=library` (made-up targets, skills and servers; nothing leaves the device).

## Plugins

Additions you switch on in Settings → Plugins get their own tab next to Board and Inbox (phone bottom
bar, desktop header with ⌘5–⌘9, ⌘K palette). A plugin's board uses the board's columns (New, Doing, Waiting,
Done, same meaning and look as the board) unless it brings its own; a card opens a
detail view with sections (summary, facts, messages, proposed actions, an editable draft, feedback,
buttons). Moving cards: drag or right-click on the desktop, long-press on touch screens.

- Plugins run on the backend and only send views; nothing of a plugin runs on the phone or in the browser.
- Switching one on shows what it may do (capabilities) and needs a yes; settings come from the manifest,
  secrets are write-only.
- Anything that leaves the machine (sending a mail, …) needs a setting, a confirmation with the exact
  summary and an approval bound to that state of the item; it is recorded in the inbox.
- Board and Inbox are unchanged while no plugin is on. The web UI shows plugin tabs as "open in the app".
- Writing one, the API and the security model: [plugins.md](plugins.md), [ADR 0015](decisions/0015-plugin-host.md).

### Mails

The bundled **Mails** plugin puts your inbox on a board, one card per thread, in the board's own columns
with the board's meaning; the finer status is a badge on the card:

| Column | A thread is here when … |
|---|---|
| **New** | it is new or has a new message, not analysed yet |
| **Doing** | Hermes works on it: analysing, proposing again after feedback, creating the draft, sending |
| **Waiting** | it is your turn: a proposal (*Vorschlag* / *Überarbeitet*), a draft created (*Entwurf angelegt*), an error (*Fehler*) |
| **Done** | by you: done, archive (*Archiviert*) or a send you confirmed (*Gesendet*); or by your mailbox: the thread left the inbox there (*Im Postfach erledigt*). A new message puts it back to New |

- Hermes reads every new thread and writes a **summary of the whole thread**, **proposed actions** and a
  **reply draft** (in the thread's language, with your style and signature from the settings).
- In a thread's detail: edit the draft, **Create as draft** (in your mailbox), **Send** (only if the mail
  server can send and *Allow sending* is on; always with a confirmation that shows the exact mail), give
  **feedback** and get a new proposal, **open as chat** (a prefilled Hermes chat that runs when you send it),
  *Do it with Hermes* per proposed action, *Archive*, *Done*, and the original messages.
- A new message in a thread puts it back to *New* and analyses it again. A draft that goes to addresses not
  in the thread is flagged.
- Any mail MCP server Hermes has: the companion Hermes plugin `hermes-ui-mail` maps the operations to the
  server's tools (presets by tool names, or your own mapping). Setup and the mapping format:
  [hermes-plugins/hermes-ui-mail/README.md](../hermes-plugins/hermes-ui-mail/README.md). Without the companion
  the tab explains the setup.
- Sync every N minutes (setting) or *Sync now*; inbox only by default, last N days, at most N threads; cached
  threads are dropped after the retention time. A push says how many new threads there are, nothing more.

**The mailbox follows the board** (needs a mail server whose tools can change labels, see the companion's README):

- **Handled in your mail app:** a card whose thread the list no longer returns is looked up in the mailbox
  (up to 20 per sync). Archived, deleted, in the trash or not found → *Done* with the badge *Im Postfach
  erledigt* ("Done in mailbox"). When the mail server's answer does not tell, the card stays as it is.
- **Archive** (every card's detail): takes the thread out of the inbox (removes `INBOX`; nothing is deleted,
  trashed, marked as spam or as read) and moves the card to *Done* (*Archiviert*). It replaces *Ignore*; older
  ignored cards show as *Archiviert* "on the board only" and can still be archived in the mailbox. Without a
  server that can archive, the button only clears the card on the board and says so. When Hermes finds no
  reply and nothing to do, *Archive* is the first button; *Archive when nothing is to do* (setting, off) does
  it by itself.
- **Done archives too** (*Done archives in the mailbox*, on by default): the *Done* button, a confirmed send and
  moving a card to Done (drag or the card menu) take the thread out of the inbox; moving it back to New or
  Waiting puts it into the inbox again.
- **Labels** (*Set labels automatically*, on): every analysis picks fitting labels among your mailbox's own
  labels (never system labels), guided by *Label rules* ("Invoices: invoices and receipts", one per line), and
  sets the missing ones. A later analysis removes only labels the plugin set itself; labels you set are never
  touched. Threads analysed before get a label-only pass (5 per run). Labels show as chips on the card and in
  the detail ("Labels set by Hermes"); a failure shows *Fehler* with the reason, once. New labels are created
  only with *Create missing labels* (off) and a server that can.

## How it talks to Hermes

- **Read:** `$HERMES_HOME/state.db`, opened read-only (`node:sqlite`) and polled every 1.5 s, plus the Hermes gateway's event stream.
  Also read-only, every 15 s: `$HERMES_HOME/cron/output/` (run archives) and `cron/jobs.json` (job names) for [automations](#automations-in-the-inbox).
- **Write:** like the Hermes desktop app does it. The backend gets a single-use ticket from `gateway.sock`, then uses the gateway WebSocket with JSON-RPC `session.create`, `prompt.submit`, `session.resume`, `session.interrupt`, `approval.respond` and `clarify.respond`. Images go through `/api/chat/image-upload`, voice through `/api/audio/transcribe`.
- **Library writes:** only when you act in the Skills & MCPs tab (or for an item with auto-sync on): one server in `config.yaml` / `.claude.json` / `config.toml`, `skills.disabled`, and skill folders. Atomic, with a `.bak`; never `auth.json`, token stores or `.credentials.json` ([ADR 0016](decisions/0016-library-skills-and-mcp-servers.md)).
- **Plugins:** a plugin with the `hermes.rpc:<companion>` capability calls `plugin.<companion>.<method>` on the same WebSocket (methods a companion Hermes plugin registered with `ctx.register_rpc`); `hermes.chat` creates a prefilled chat in New Task that starts only when you send it.
- **Never:** it writes nothing else under `$HERMES_HOME`, never restarts the Hermes gateway, and sends no commands to the Paseo daemon. The one write to Paseo is your own answer to a permission request from the inbox, through paseo-mcp.

