# 0020 – Other Hermes profiles on the board

- Status: accepted
- Date: 2026-12-02

## Context

Hermes v0.23 runs one gateway for every profile (`gateway.multiplex_profiles`). A setup often has a main
profile, where the user chats, and bot profiles (`work`, `research`, …). The bot profiles run as one-shot
chats (`hermes -p work chat -q …`), which a main chat starts through the `terminal` tool, and as crons.
hermes-ui reads the main home's `state.db` and talks to the gateway through the main home's `gateway.sock`.

hermes-paseo-bridge 0.3 runs in every profile. A Paseo agent that a bot's one-shot chat starts reports to
that chat while it runs. Once the chat is over, it reports to the main chat that ran it. Such agents carry
`hermes_parent_session_id`.

## Decision

The **board and the inbox show the main profile's chats only**. What other profiles do appears on the
card of the chat that caused it:

- A one-shot chat a chat ran is an agent chip on that chat's card. This already works (`hermes-children`,
  `hermes:<profile>:<session>`).
- Paseo agents of that one-shot chat are linked to the same card through `hermes_parent_session_id`, one
  of the `SESSION_LABELS`. So the card stays in Doing while they run.
- `wake-state.json` is read for the main home and for every `profiles/<p>`. A wake for the main chat
  comes from the main profile's bridge.
- "Doing until nothing is pending" (ADR 0019) therefore holds across profiles for the work a chat starts.

Not done: cards for the bot profiles' own sessions (crons, one-shot chats started by scripts), and
writing to them.

## Why

- **Noise.** Bot sessions are mostly crons and one-shot runs. A card for each would flood the board.
  Their result already reaches the chat that asked for it.
- **Writes.** hermes-ui creates and resumes sessions over one gateway connection without a profile. A
  card of another profile would need profile-aware session tickets and writes for every action.
- **Polling.** The board's change feed (`watermark`/`changedSince`) runs on one database. Every profile
  would add one more.

## Consequences

- The result of a bot cron that no chat started shows in the bot's own delivery target (its home
  channel, or its log), not in hermes-ui.
- If a bot profile ever needs its own board, it is a separate hermes-ui with `HERMES_HOME` pointing at
  that profile's home.
