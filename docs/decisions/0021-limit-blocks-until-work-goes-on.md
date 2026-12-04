# 0021 – A usage limit blocks a chat until its work goes on; Hermes UI continues it once

- Status: accepted (amends [0002](0002-paseo-integration-read-only.md): a second, narrow write path)
- Date: 2026-12-02

## Context

The usage-limit indicator from PR #45 had two states: *switching* ("Limit reached, switching to
<account>") and *waiting* ("All accounts limited, takes over at HH:MM"). In practice:

- **The target was a guess.** It was the first free account of paseo-multi-account's list. That list holds
  every configured Claude login, also logins that agents never switch to. Nobody had promised a switch to
  that account. A card showed "switching to <account>" for hours although nobody switched.
- **It did not end by itself.** It ended only when a successor with a `predecessor` label existed, or when
  a time window was over (15 min for switching, reset + 10 min for waiting). The window counted from the
  agent's `updatedAt`, which a reload resets. After the window the card fell back to a plain error, even if
  the account was still limited.
- **Nobody continued the work.** If no orchestrator restarted the agent after the reset, the chat stayed
  where it stopped.

What the other parts can do (checked in their code, 2026-12):

- **Hermes:** the gateway has no event or RPC for its credential pool or for a rotation. When every
  credential is exhausted, Hermes retries inside the turn (bounded), then ends the turn with
  `message.complete` + `error_surface` (`rate_limit`, `resets_at`). It does not retry later.
  `~/.hermes/auth.json` keeps per credential `last_status` (`exhausted`/`dead`), `last_status_at`,
  `last_error_reset_at` and `status_cleared_at`. Hermes clears an exhausted entry lazily, on its next pick
  after the reset, otherwise one hour after `last_status_at`.
- **hermes-paseo-bridge:** it injects an agent's limit event into its chat right away, like any turn end.
  It has no scheduler, and its paseo-mcp access is a `read` token. It does not know the account pool.
- **paseo-multi-account:** it switches accounts only when told to (`switch`). A switch reloads the open
  chats onto the new active account. New chats and resumed chats always run on the active account.
- **paseo-mcp:** `paseo_send_message` continues an agent's chat with its whole context. It refuses
  archived agents.

## Decision

1. **One general indicator: "Limit reached".** It shows the same way whether a Paseo agent of the chat
   or Hermes' own model credentials are blocked. "free from HH:MM" is added when the reset of the account
   the work continues on is known. No target account is shown, ever.
2. **It shows only while the work is blocked.** A Paseo block is the newest limited agent that the chat
   started or steers, archived ones included. It is over when any of these happens:
   - a successor (`predecessor`) of the agent exists;
   - an agent of the chat was created after the hit;
   - the agent runs again;
   - Paseo no longer reports it as `error`.

   A Hermes block is the limit of Hermes' last turn (stored across restarts), or its in-turn
   "rate limited — resets in …" wait. It is over when a turn starts or ends without a limit.
3. **Free again** means the following:
   - Paseo: the account the agent continues on is free. That is the pool's *active* account, else the
     agent's own. Pool data counts only when it was read well after the hit, because usage is cached.
     Without pool data, the reset the message names plus a grace period counts, else 5 hours.
   - Hermes: an exhausted credential of the provider is due (`last_error_reset_at`, else
     `last_status_at` + 1 h), or the pool was reset after the hit (`status_cleared_at`). Without exhausted
     entries, the `resets_at` Hermes named counts.
4. **Hermes UI's backend continues the work once per limit** when it is free again and the chat itself is
   not busy (a running turn, a pending wake):
   - a Paseo agent that is not archived gets `paseo_send_message` ("Your usage limit is over. Continue
     where you left off."). This goes through paseo-mcp on a short-lived client, like answering a
     permission. The agent keeps its context;
   - Hermes' own limit, an archived agent, or no paseo-mcp: the chat gets a marked turn
     (`[Hermes UI: usage limit over] …`, shown as an event, not as the user's words). Hermes, the
     orchestrator, carries on: it continues or replaces the agent.

   Each continuation is recorded before it is sent, under the limit's key (source, agent or chat, time of
   the hit), in `<dataDir>/limits.json`. No limit is continued twice, also not after a restart.
   `HERMES_UI_LIMIT_RESUME=off` keeps only the indicator.
5. **The card stays in Doing** while blocked and while being continued, with no time limit. If the
   continued work does not start within 10 minutes, the indicator goes and the normal column rules apply.
   The same happens when the user moved the card to Done, and when nothing can continue it (resume off,
   gateway and paseo-mcp unreachable).

## Amendment (2026-12-02, after desktop-spike-25)

desktop-spike-25 sent "continue" to agents on bot-02 every 3–5 minutes. bot-02 was limited until 00:20, and
every new error said so. It also sent a Hermes turn ("start a successor") for an archived agent whose work
was done. Three causes:
- **The wrong account decided.** "Free" was measured on the pool's active account (bot-03, free). The
  agent's own account did not count: paseo-multi-account keeps an agent on the account it was assigned.
  Matching the agent's label `bot-02` to the pool id `claude-bot-02` also failed.
- **The message's reset did not count once the pool said "free".**
- **Every new limit error is a new limit event** (a new key), so "once per limit" allowed one continuation
  per error, about every 3 minutes.

Changed:
- "Free" is the agent's own account only (assignment, else label; matched by id, label or short form).
- The reset the message names always counts.
- Continuations of the same agent (or chat) back off: 30 min after the last one, doubling per continuation
  within a day, at most 6 h.
- Archived agents are never continued and never announced to Hermes. If the chat was active after the
  archiving, they block nothing.
- A failed `paseo_send_message` no longer falls back to a Hermes turn.
- The limited agent's own `needs-attention` (its error, no open permission) keeps the card in Doing.

Decision 4 above reads accordingly: point 3's "the pool's *active* account" and point 4's Hermes turn for an
archived agent are replaced by this amendment.

## Why in Hermes UI and not in hermes-paseo-bridge

Hermes UI's backend already has everything the decision needs:
- the account pool, Hermes' credential pool, the reset times and the card's state (successor, running
  turn, pending wake);
- a write path to Hermes (`prompt.submit`, the same one the user's messages take).

The bridge would need all of that first, plus a persistent scheduler and a write token for paseo-mcp.
Hermes' own limits, which have no Paseo agent at all, would stay out of its reach. Then two places would
decide when a limit is over, and the indicator and the continuation could disagree.

Continuing an agent directly breaks 0002's "Hermes steers its agents". The exception is kept narrow:
- one fixed message, once per limit;
- only for an agent that stopped on a limit;
- only after its account is free;
- logged, and it can be switched off.

Anything that needs a decision (an archived agent, a successor) goes to Hermes as a turn.

## Consequences

- The indicator can no longer promise a switch nobody makes. It never hangs: every end is either an
  observed event or a bounded timeout.
- A limited agent continues without an orchestrator once its account is free. An orchestrator that is
  faster (a successor, a switch and its own message) wins, and nothing is sent twice.
- If paseo-multi-account's active account stays limited while another one is free, the work waits for the
  active one. Switching accounts stays the orchestrator's or the user's choice.
- `auth.json` is read only while a card shows a Hermes limit. Only the status fields are kept. Tokens are
  never kept or logged.
- `HERMES_UI_LIMIT_SWITCH_MINUTES` is gone. `HERMES_UI_LIMIT_GRACE_MINUTES` now means the time after a reset
  before the work counts as free (default 2).
