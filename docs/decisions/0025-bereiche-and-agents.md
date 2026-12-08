# 0025 – Areas (Bereiche) hold several agents that work at once

- Status: accepted
- Date: 2026-12-08
- Extends: [0024](0024-projects-and-labels.md)

## Context

ADR 0024 made every Hermes profile a project of its own: one profile at a time, fully apart. In practice
two needs pull in different directions. Several agents (profiles with their own soul, memory and skills)
should work together on the same things, and areas of life (work, private, a club) should stay apart.
Hermes already has both pieces: the Hermes Desktop app files bots into **sections**
(`ui_meta['hermes-bots'].sectionId/sectionName` on each profile), a profile with that block runs in bot
mode and can reach other bots with `message_agent`, `groups.*` runs group rooms of 2 to 6 profiles, and
`cron.manage` keeps routines per profile.

## Decision

**An area (Bereich) is a Hermes Desktop bot section.**

- The switcher next to the logo switches the area, no longer a single profile. Profiles without a section
  are in **General** ("Allgemein"). Hermes UI keeps `<data-dir>/bereiche.json` beside it: areas that have
  no agent yet and the chosen lead of each area.
- Settings → Areas creates, renames and deletes areas (deleting moves the agents to General) and picks the
  **lead agent**. Settings → Agents (formerly Projects) files an agent into an area. Both write the
  `hermes-bots` block with Hermes' per key revision check (`ui_meta_expected_revisions`); a conflict is a
  409 and nothing changes.
- The lead is the profile the backend is switched to (ADR 0024's active profile). Its data dir holds the
  board, drafts and inbox of the whole area.

**All agents of the active area are served at once.**

- `MultiStore` reads every agent's `state.db` and merges lists; per session calls go to the owning agent.
  `MultiGateway` keeps one ticketed WebSocket per agent and routes session calls by owner. Card ids stay
  Hermes session ids; every card carries `agent`.
- **Board:** one board for the area, each card shows its agent. An agent chip filter (OR) sits in front
  of the label chips; both combine with AND (`GET /api/sessions?agents=&labels=`).
- **New Chat** has an agent picker, the lead is preselected. A peer agent gets no model choice.
- **Bot Chat:** one standing chat per agent, titled "Bot Chat" (the name Hermes Desktop uses), opened or
  created from the agents screen.
- **Routines** per agent through `cron.manage` on that agent's connection (list, add, pause, resume,
  remove), delivered to the agent's Bot Chat.

**Labels belong to the area.** A label exists in every agent of the area as a Hermes project with the same
name, folder (`<HERMES_UI_PROJECTS_DIR>/<area>/<label>`), primary path and colour. Hermes UI creates the
missing ones (union by name) and passes renames, recolours and deletes on by name. The lead's project id
is the label id.

**Stage 2: agents work together.**

- As soon as an area has two agents, each gets a `hermes-bots` block (a title only, if it had none). That
  turns on bot mode and with it `message_agent`.
- **Group chats** through `groups.*`: create (2 to 6 agents of the area, handles from the profile names),
  read the log, send with `@handle` mentions (`@all` for everyone), rename, stop, disband. The SSE event
  `groups` follows `groups.changed`.

## Consequences

- The area boundary is kept by Hermes UI only. Hermes itself lets any bot message any other bot and a
  group can hold profiles from different sections when created elsewhere.
- Paseo linking and Hermes child tracking (ADR 0013, 0020) run on the lead agent only; a peer's
  subagents do not show on its cards yet.
- The union sync of labels can bring back a label deleted outside Hermes UI in one agent while another
  agent still has it. Delete labels in Hermes UI.
- One backend still shows one area at a time on every device.
- Without `profiles.*` there is one area with one agent; without `groups.*` or `cron.manage` the group and
  routine parts stay empty.
