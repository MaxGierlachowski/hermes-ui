# 0018: A Paseo agent with running background tasks counts as busy

- **Status:** Accepted
- **Date:** 2026-12

## Context

A card stays in Doing while an agent its chat started still works ([features.md](../features.md#linking-agents-to-chats)).
"Works" meant Paseo's status `running`, i.e. the agent is in a turn. Coding agents also start work that
outlives the turn: Claude Code's `Agent` tool with `run_in_background`, a background `Bash` command, a
`Monitor` on a command's output. The agent ends its turn, Paseo reports it `idle`, and the card moved to
Waiting although the agent was still busy and would continue on its own when that work reported back.

Paseo 0.17 already tracks this work, in two places:

- **Background work** (`backgroundWork: { count, runningCount? }` on every agent snapshot, the full list
  with `agent.background_work.list` and pushed with `agent.background_work.update`): shells and monitors.
  For Claude it comes from the SDK's background task set (`background_tasks_changed`); Codex and OpenCode
  report their own. Paseo leaves subagents and workflows out of it.
- **Provider subagents** (`agent.provider_subagents.list` / `.update`): subagents and workflows with a
  status; a background subagent stays `running` until the provider reports its end.

Both live in the daemon's memory, fed by the provider process. One gap: after a daemon restart Paseo
replays subagents from the transcript, and one without a recorded end comes back as `running`.

## Decision

1. **paseo-mcp joins both** into `backgroundTasks: { count, tasks, stale?, known }` per agent (tools,
   the `paseo://agents` resources) and publishes `agent.background_changed` when the count changes, so
   subscribers (this backend) refresh. It only asks for the subagent list of agents whose provider
   process reports background work (`backgroundWork` present): without a process nothing can run in the
   background, dormant agents are not loaded just to ask, and replayed subagents of a dead process are
   ignored. A task without activity for 3 hours (configurable) stops counting (stale guard).
2. **Hermes UI derives a state `background`:** not archived, not blocked, not in a turn, and
   `backgroundTasks.count > 0` (daemon mode: `backgroundWork`). It ranks after `running` and before
   `error`, so an earlier failed turn does not hide that the agent keeps working.
3. **`background` is busy everywhere `running` is:** the card column (N6 rule), the inbox's done rule,
   the live transcript refresh, the running-agents dot. The card note counts tasks when only background
   work is left ("2 background tasks running: Fix login"); mixed with agents in their turn it counts
   agents as before.
4. **The "agent finished" inbox entry** fires when the agent leaves busy (running or background) for an
   idle state, i.e. once after the last background task, not after each turn in between.

## Consequences

- A card no longer drops to Waiting while an agent waits for its own subagents or shells.
- The board trusts Paseo's inventory, not the agent's text. If a provider never reports the end of a task,
  the stale guard ends the count after the configured time.
- Without paseo-mcp 0.6 (older version, or `HERMES_UI_PASEO_SOURCE=daemon`) background subagents are not
  seen; shells and monitors are.
- A long-lived background process the agent started on purpose (a dev server) keeps the card in Doing
  until it ends or goes stale.
