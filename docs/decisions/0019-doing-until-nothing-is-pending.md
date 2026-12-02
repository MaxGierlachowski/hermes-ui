# 0019: A chat stays in Doing until nothing of its work is pending

- **Status:** Accepted
- **Date:** 2026-12

## Context

A card is in Doing while Hermes runs a turn for the chat or while an agent the chat started still works
([0013](0013-hermes-child-agents.md), [0018](0018-background-tasks-keep-agents-busy.md)). With the
[hermes-paseo-bridge](https://github.com/MaxGierlachowski/hermes-paseo-bridge) plugin a chat also continues
by itself: when one of its agents finishes, the plugin injects a turn with the result into exactly that
chat, and Hermes orchestrates on. Hermes v0.23.4 does the same for its own background work (a `terminal`
process started with `notify`, a background `delegate_task`).

Between the helper's end and the start of that follow-up turn there are a few seconds, sometimes more:
the plugin waits for more events of the same chat (coalescing, 5 s), the gateway checks watched processes
every 5 s and delegations every 2 s, a gateway that restarts delivers afterwards. In that gap nothing runs:
the agent is finished, no turn is admitted yet. The card dropped to Waiting ("needs you") and jumped back
to Doing, and the inbox counted the chat as done.

## Decision

1. **The bridge publishes what is on its way.** `<HERMES_HOME>/plugin-data/hermes-paseo-bridge/wake-state.json`
   lists, per session (`session_key`, `session_id`), the events not yet handed to Hermes (`pending`, `since`)
   and when Hermes accepted the last turn (`injected_at`, kept 10 minutes). It is rewritten atomically on
   every change and at least every `heartbeat_seconds` (30), emptied on unload. The board reads the main home
   and every profile when the file changes (`fs.watch`), right before it builds a card (at most every 250 ms),
   shortly after an agent update and at least every 2 s, and maps the session to its card through the
   lineage (`rootOf`). The agent's end and the plugin's entry arrive within milliseconds of each other, so
   the card does not show Waiting in between.
2. **Pending wake = Doing.** A card whose session has `pending > 0`, or an `injected_at` newer than its last
   activity, is in Doing (`agentColumn({ wake })`). After that the chat's own state takes over: a queued
   admission or a running turn is Doing already (`columnFor`), and the turn's end writes activity newer than
   `injected_at`.
3. **Hermes' own background work, same rule, from data Hermes already writes:** a `terminal` process with
   `notify` that is gone but whose completion notice is not in the chat yet counts as running (at most
   `NOTIFY_GRACE_S` = 120 s after it was first seen gone); a background delegation that completed with
   `delivery_state = 'pending'` counts as running (at most `DELIVERY_GRACE_S` = 15 min after completion).
4. **Agents of agents** (`parent_agent`, set by paseo-mcp 0.7; Paseo's `paseo.parent-agent-id`) inherit
   their parent's card links, recursively, so a descendant that runs keeps the card in Doing too. The bridge
   wakes the chat for a descendant only when it is blocked or its parent no longer runs; otherwise the parent
   orchestrates it.
5. **Waiting stays Waiting where a person is needed:** the chat's own approval or clarify question wins. An
   agent's permission request goes to Hermes first (the bridge wakes the chat with it), so while that wake is
   on its way the card is in Doing; once Hermes' turn ended without answering it, the blocked agent makes the
   card wait again.
6. **No new indicator.** The card is in Doing with the notes it already had.

## Guards (a silent session must not hold a card in Doing)

- The wake file counts only while `updated_at` is at most three heartbeats old (plugin unloaded, gateway
  stopped, bridge crashed → ignored within 90 s).
- An entry older than 15 minutes is ignored, whatever the file says.
- The process and delegation graces above are bounded.
- Restarts lose nothing: the bridge keeps pending events in its SQLite store and rewrites the file at start;
  Hermes keeps queued turns in `state.db` and runs them after a restart.

## Consequences

- One more file read every 2 s (only re-parsed when its mtime changes).
- A chat without the bridge behaves as before; the process and delegation rules need no plugin.
- The contract is generic: any plugin may write the same file shape under its own name if the board learns
  to read it; for now the board reads the bridge's path.
