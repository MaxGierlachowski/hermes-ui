# 0022 – The Chat tab: one session per message, apart from the board

- Status: accepted
- Date: 2026-12-04

## Context

The board is for work: a card per chat, columns, done only by the user (ADR 0007). A quick question ("what
time is it in Tokyo", "a regex for a postcode") needs one answer. As a card it has to be moved to Done and
found again among thousands of others. Slack connected to Hermes already works for this: every message is
its own conversation, the answer comes in a thread under it.

## Decision

A permanent **Chat** tab next to Board (⌘J; on the phone in the bottom bar):

- **Every message starts its own Hermes session** (`POST /api/quick`). Under it a thread line as in Slack:
  number of replies, time of the last reply, who wrote. A click opens the thread in the pane on the right
  (desktop) or as a screen (phone). The thread is the regular thread pane, with the message on top, a
  "N replies" line under it and no board column. Streaming, images, voice, files, approvals and stop
  work as in any chat, through the same `/api/sessions/:id…` endpoints.
- **Marked when created, kept apart on the server.** hermes-ui marks the session in
  `data/quick-chat.json` right after `session.create`, before its first turn (`src/quick-chat.mjs`, next
  to `board.json`; Hermes' `state.db` stays read-only, ADR 0006). The board query leaves marked sessions
  out in SQL before its LIMIT (also when an old column override pins them), changes of them go out as
  the SSE event `quick` instead of `session`, and the feed (`GET /api/quick`, keyset cursor) has only
  them. A thread of a board chat never shows in the Chat tab, a Chat-tab thread never next to the board.
- **Inbox:** finished turns, errors and questions of these chats land in the inbox like any other's,
  marked `quick`; opening one goes to the thread in the Chat tab (push URL `#/chat/<id>`). Search finds
  them and opens them there too.
- **Profile:** the tab belongs to the profile this backend runs in, labelled "Default" for the main home
  (ADR 0020: one profile per hermes-ui).

## Consequences

- The board stays the place for work; the Chat tab has no columns and no Done. A Chat-tab chat that turns
  out to be work can move onto the board (2026-12-08): the board icon in the thread's header
  (`POST /api/quick/<id>/card`) removes the mark and pins the session like a card started on the board.
  There is no way back.
- A session started for the Chat tab elsewhere (Slack, the desktop app, a script) is a board chat: only
  hermes-ui's own `POST /api/quick` marks one.
- `data/quick-chat.json` is hermes-ui state. Without it (a new data dir) former Chat-tab sessions show on
  the board again as ordinary chats.

## Alternatives considered

- **A marker in Hermes' session** (title prefix, source): Hermes owns the title and may rewrite it; a
  source of our own needs a change in Hermes' gateway. The board's own state file is where hermes-ui keeps
  such facts already (drafts, overrides, test marks).
- **One long session for the whole tab:** one context for unrelated questions, and no thread per message.
- **Filtering only in the app:** older clients and the web UI would still show the sessions as cards.
