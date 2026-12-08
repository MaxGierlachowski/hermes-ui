# 0024 – Hermes posts in the Chat tab within backend limits; a hidden cleanup service

- Status: accepted
- Date: 2026-12-08

## Context

Cron and webhook runs report into the inbox (ADR 0014). Most of that is routine; now and then a run finds
something that should reach you at once (a crash in production, a failed backup) or is worth a look (a
suggestion). The inbox does not stand out for that, and a board card is too heavy for a suggestion.

At the same time the board fills up: cards wait for days after the work is over, and an agent's notice
about a timer that ran out used to pull a finished card out of Done although nothing changed.

## Decision

**Hermes as an author in the Chat tab.** A run asks for a post with a marker line at the top of its reply
(`[chat:critical|suggestion fp=<fingerprint>] Headline`) or through `POST /api/quick/promote` /
`hermes-ui promote`. The run's own session moves into the feed (`quick-chat.json`, author `hermes`,
urgency, headline), so its whole analysis is the thread and a reply continues it.

**The backend decides, not the model** (`src/proactive.mjs`), in this order:

1. Opt-in per automation (`off` by default, `critical`, `all`), keyed like the inbox groups
   (`cron:<job>`, `webhook:<route>`, `notify:<group>`).
2. The same fingerprint within `dedupeDays`: a repeat counted on the existing post, never a new post.
3. A daily budget (default 5) and a pause per automation (default 30 min).
4. Quiet hours mute the push only; critical posts push anyway unless `quietCritical` is on.

What a run counts as critical stays with the user's own skill or job prompt; the repo only knows the
marker and the limits.

**Runtime settings** (`src/settings.mjs`, `settings.json`, `GET`/`PUT /api/settings`): the limits above,
the opt-in, default models for chats, automation runs and the cleanup service, and the cleanup options.
`normalize()` is the one place that knows the shape.

**Done stays Done on automatic messages.** A Done override now ends only when the user types in the
session (`parseUserMessage(...).type === 'user'` after the override), not on any new message. Agent
updates, cron and timer notices no longer reopen a card.

**Cleanup service** (`src/cleanup.mjs`), off by default: on a timer it collects candidates (idle cards in
Waiting, Done cards with automatic updates since, hidden sessions of agent updates), asks a hidden Hermes
session once for all of them with a strict JSON answer, and applies only actions allowed for each kind.
A signature per card means an unchanged card is not asked about again, so a quiet board costs no model
call. Its sessions are listed in `cleanup.json` and never become cards.

## Consequences

- Hermes' cron jobs keep the model of their own configuration; the automation model applies to runs
  Hermes UI starts. Hermes UI still does not write Hermes' files (ADR 0006).
- A post leaves the inbox entry as it is; the inbox stays the full record.
- Cleanup moves are ordinary column overrides (`by: 'cleanup'`), undone by dragging the card.

## Alternatives considered

- **The model posts freely:** no guarantee against a noisy job; limits in a prompt are advice, not limits.
- **A new card per critical run:** the board was already too full; the Chat tab is where short things go.
- **Cleanup as a visible cron job in Hermes:** it would show in the inbox and on the board itself, and its
  model and schedule would live outside Hermes UI's settings.
