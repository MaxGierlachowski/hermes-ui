# Design

Hermes UI is a tool you glance at many times a day: which chats need me, what is running, what just
finished. The design keeps that calm and fast. This page describes the direction, the tokens as they
are in the code, and the rules that came out of real use. Phone-specific standards are in
[mobile-audit.md](mobile-audit.md).

## Direction

The look started from a handful of public Dribbble shots of agent Kanban boards, an AI chat with a
contextual side panel, and later from mobile chat and task apps (ChatGPT, Claude, Linear, Slack,
Todoist). What was taken from them:

- **A quiet, Linear-like surface.** Neutral greys, hairline borders, almost no colour. Depth comes from
  one step of lightness per layer (canvas, column, card), not from shadows.
- **One accent.** Indigo, used only for the primary action, focus and selection.
- **Status as a small dot,** not as coloured cards. Live state pulses; nothing flashes.
- **Cards say what the agent is doing now:** title, one muted line of current activity (tool call,
  last reply, or the open question), source and time.
- **A thread like a chat app:** the user's messages in a grey bubble on the right; Hermes' text without
  a bubble on the canvas; tool calls as one-line monospace chips that expand.
- **Approvals stand out without shouting:** a block with an amber left border, the command or question,
  a primary "Allow" and a quiet "Deny". After an answer it collapses to one line.
- **Desktop:** the thread is a resizable panel next to the board, without a backdrop.
- **Phone:** the thread is a bottom sheet, columns are tabs, approval buttons are full width, the
  composer is one pill-shaped row (attach · text · one round button that is mic, send or stop).

## Principles

1. **Calm by default.** Colour only for state and the one primary action.
2. **No layout jumps.** Optimistic updates (a dragged card lands where it was dropped), images keep their
   aspect ratio, new messages append at the bottom.
3. **Show the last known state at once,** then refresh quietly (the app's cache, thin progress bar).
4. **Never lose what the user typed.** Drafts survive closing a thread; messages sent during a turn stay
   visible as "waiting".
5. **Not everything in a user row is the user.** Webhook and cron deliveries, background notices and
   gateway metadata render as event cards or meta lines, never as the user's bubble.
6. **Touch is first-class, desktop stays exact.** Touch changes live behind `pointer: coarse`.
7. **Edge to edge.** The page colour fills status bar and home-indicator areas; no foreign colour strips.
8. **Respect the system:** light or dark from the OS by default, `prefers-reduced-motion`, the device
   language.

## Colour

Web tokens are CSS variables in `web/src/index.css` (OKLCH). The app uses the same values as hex in
`app/src/lib/theme.ts` and its global CSS.

| Token | Light | Dark |
|---|---|---|
| `background` | `#fafafa` (oklch 0.985 0 0) | `#09090b` (oklch 0.141 0.005 286) |
| `foreground` | `#09090b` | `#fafafa` |
| `card`, `popover` | `#ffffff` | `#18181b` (oklch 0.21) |
| `muted`, `secondary`, `accent` | `#f4f4f5` | `#18181b` / `#27272a` |
| `muted-foreground` | `#71717b` | `#9f9fa9` |
| `border`, `input` | `#e4e4e7` | `#27272a` |
| `primary`, `ring` | `#615fff` (oklch 0.585 0.233 277) | same |
| `destructive` | `#e7000b` | `#ff6467` |

**State colours.** One token per meaning. The base colour is for dots and tinted surfaces
(`bg-warning`, `bg-warning/10`, `border-warning/30`). `-foreground` is for text and icons on the canvas
or on a tinted surface (`text-warning-foreground`, icon tone `warning-foreground`). In the app they
are CSS variables in `app/src/global.css`, Tailwind colours in `app/tailwind.config.js`, and hex
values for icons in `app/src/lib/theme.ts`. The web UI uses the same Tailwind palette values.

| Token | Light | Dark | Used for |
|---|---|---|---|
| `success` / `success-foreground` | `#10b981` / `#047857` | `#10b981` / `#6ee7b7` | Done, connected, in sync, test passed, added diff lines |
| `warning` / `warning-foreground` | `#f59e0b` / `#b45309` | `#f59e0b` / `#fcd34d` | Waiting, open approval, permission notices, out of sync ("Weicht ab") |
| `info` / `info-foreground` | `#6366f1` / `#4338ca` | `#6366f1` / `#a5b4fc` | Doing (pulsing while a turn runs), a running agent, "will be written" |
| `neutral` | `#a1a1aa` | `#71717a` | New Task, idle, off (`neutral/50`: archived, unknown) |
| `destructive` | see above | | Error, disconnected, removed diff lines, danger buttons |

`app/src/components/ui/tone.ts` maps the plugin API's tones (`default info success warning danger
muted`) to these classes: `TONE_DOT`, `TONE_SURFACE` (badge and notice border + tint), `TONE_TEXT`,
`TONE_ICON`. Columns, agent chips, plugin cards, notices, inbox icons, toasts and Skills & MCPs all go
through it. No component uses raw palette colours (`amber-500`, `emerald-…`) or hex for a state.

Approval and permission blocks use a 3 px amber left border with a light amber tint. The installed
PWA's `theme-color` is `#fafafa` / `#09090b` and follows the theme at runtime. Code blocks use Shiki
with a light and a dark theme.

## Typography

- **Web:** [Geist](https://vercel.com/font) (variable, OFL-1.1) for everything, with the stylistic
  alternates `cv11` and `ss01`; monospace for code, paths and tool chips.
- **App:** the platform's system font, so text scales with the OS settings; monospace for code.
- **Sizes:** dense on desktop. On touch screens no text is below 11 px and every input field uses
  16 px.
- **App type scale** (`app/tailwind.config.js`), besides Tailwind's `xs` 12, `sm` 14 and `base` 16:

  | Class | Size | Used for |
  |---|---|---|
  | `text-meta` | 11 px | meta lines, chips and small badges, timestamps, counts |
  | `text-label` | 12.5 px | column and section headers (desktop) |
  | `text-dense` | 13 px | card titles and dense text with a mouse, small buttons, field labels |
  | `text-touch` | 15 px | body text and card titles on touch screens |

  They set the size only (line heights stay with the element), and `cn()` knows them
  (`app/src/lib/utils.ts`). Use them instead of `text-[11px]`, `text-[13px]` and the like.
- Long URLs and code wrap anywhere; wide tables scroll inside themselves. Nothing may make a thread
  wider than the screen.

## Shape

- Base radius `--radius: 0.5rem` (8 px). Derived steps: 0.6×, 0.8×, 1.4×, 1.8× and more.
- Bottom sheets on phones: 16 px top corners. The touch composer: 22 px (pill).
- 1 px borders at rest; no resting shadows.

## Layout

Every tab (Board, Inbox, Skills & MCPs, plugin tabs) uses one layout system,
`app/src/components/ui/page.tsx`. The area the tabs share (`TabArea`) measures **its own width** with
`onLayout`, not the window's: the chat pane next to it takes space, and a tab must look right at whatever
is left. It is measured once for all tabs (`TabPage` is one tab in it), so a hidden tab already has the
right size when it is shown. No tab has a fixed maximum width; tabs fill the space they get.

| Token | Value | What it does |
|---|---|---|
| `compact` | < 720 px (`PAGE_MEDIUM`) | phones, a narrow window, 1024 px with the chat pane open: one column, the phone's controls on touch screens |
| `medium` | 720–1199 px | a tablet, 1440 px with the chat pane open |
| `wide` | ≥ 1200 px (`PAGE_WIDE`) | a desktop window without the chat pane |
| `PAGE_PAD` | 12 px compact, 16 px medium and wide | outer padding of the toolbar, lists, grids and board columns |
| `BOARD_COLUMN_MIN` | 180 px | board columns (the board and plugin boards) share the width while each gets this much; below, they keep 180 px and the row scrolls sideways instead of squeezing |
| `PAGE_GAP` | 12 px | gap between board columns |
| `gridColumns` | 1 compact · 2 medium · 3 wide · 4 from 1600 px | card grids (Skills & MCPs) |
| `MEASURE` | 680 px | readable line: text inside a row or card stops here, the row stays as wide as its pane |

What each tab does with its size:

- **Board, plugin boards:** columns side by side at every desktop size, scrolling sideways when the
  tab is narrower than four 180 px columns. Tablet: two per screen with snap. Phone: the pager.
- **Inbox:** compact is one column ("Needs you" above the history). From medium on two panes: "Needs
  you" on the left (45 % of the tab, 360–660 px, so an approval's four buttons fit in one row on a wide
  window), the history fills the rest; each pane scrolls on its own. In the medium pane the cards' "Open
  in thread" button is its icon. Text lines of history rows and reports keep `MEASURE`.
- **Skills & MCPs:** the phone's list when compact, a card grid from medium (`gridColumns`).
- **Toolbar:** `TabBar` is the bordered bar under the header (segmented filters, search, chips,
  actions); it pads with `PAGE_PAD`. A tab without controls (the board) has none.
- **Empty states:** a whole tab with nothing to show (no results, unreachable, a plugin that does not run)
  is `EmptyState`: the dashed box, at most 480 px wide, centred in the tab both ways. An empty section
  of a tab (a board column, "Needs you", the history) is an `EmptyBox` filling that section.
- **Header:** the search field gives way first, so "New chat" stays in a 1024 px window.

## Components

**Web (`web/`):** [shadcn/ui](https://ui.shadcn.com) (style `radix-nova`, Radix and Base UI
primitives) on Tailwind 4, plus:

- Dice UI Kanban on dnd-kit for the board,
- prompt-kit for the composer, chat container, markdown and loaders,
- cmdk for the ⌘K palette, sonner for toasts, react-resizable-panels for the thread panel,
- next-themes for light/dark, lucide icons, react-zoom-pan-pinch for the touch image viewer.

Touch sizing is built into the base components ([ADR 0011](decisions/0011-touch-sizing-desktop-unchanged.md)),
so there is no separate mobile component set.

**App (`app/`):** NativeWind 4 (Tailwind classes in React Native) with the same tokens, a small
set of own primitives in `app/src/components/ui/`, lucide icons, react-native-marked for Markdown,
FlashList for lists, a native pager for the board columns, and Reanimated for motion. Every tab builds
on the same primitives:

| Primitive | What it is | Used by |
|---|---|---|
| `card` → `CardShell` | the board card: 8 px radius, `px-3 py-2.5` with a mouse; 11 px radius, `px-3.5 py-3` on touch; hover border | session cards, plugin cards, Skills & MCPs items |
| `card` → `Card` | a box of grouped content: 11 px radius, border, `bg-card` | settings sections, detail blocks (targets, files, config, sync plans) |
| `badge` | a pill (`default`) or the board's chip (`size="sm"`: 6 px radius, 11 px), tones `muted info success warning danger` | plugin card badges, target chips, copy states |
| `status.tsx` → `StatusDot` | the 8 / 10 px status dot, pulsing while running; a column or a tone | board, thread header, Skills & MCPs items |
| `notice` | a tinted box with icon, title and indented body | plugin notices, out-of-sync notice, connection test, skill problems |
| `page` → `TabArea`, `TabPage`, `usePage`, `TabBar` | the area the tabs share (measures its width: compact, medium, wide), one tab in it, the page tokens and the toolbar ([Layout](#layout)) | every tab |
| `empty` → `EmptyBox` | the dashed empty state of a section | board columns, inbox |
| `empty` → `EmptyState` | a whole tab with nothing to show: the dashed box, centred, at most 480 px | Skills & MCPs, plugin tabs |
| `section-label` | the uppercase 12 px heading | settings, plugin details, Skills & MCPs details, sheets |
| `dialog` | `OVERLAY`, `DIALOG` and `DialogHeader`: the web UI's dialog | New chat, plugin confirmations, Skills & MCPs dialogs |
| `board/ColumnTabs` | the phone board's column tabs over the pager (pill follows the finger, `warning` dot when a card waits) | board, plugin boards on the board's columns |
| `button`, `input`, `segmented`, `switch`, `kbd`, `spinner`, `icon` | controls | everywhere |

Wide screens show details as a side sheet with the thread pane's header (status dot, 15 px title,
12 px meta line); phones show them as a full screen with the plugin detail's header (back arrow, 16 px
title). Toolbars follow the inbox (a bordered bar above the list: segmented controls, ghost and small
buttons).

## Motion

| Where | Duration |
|---|---|
| Web hovers, state changes | mostly 100–200 ms |
| App screen push (iOS-style slide) | 250 ms on iOS, 200 ms on Android |
| App bottom sheet | 220 ms in (ease-out), 160 ms out |
| App image viewer | 150 ms fade in, 120 ms out |
| Status dot pulse, progress bar | 1.1 s loop |
| Background refresh indicator | appears only after 150 ms, so fast refreshes do not flicker |

Ease-out, no bouncy springs for layout. Sheets spring back only when a drag is too short to close.
The web UI shortens every animation to 1 ms under `prefers-reduced-motion`.

## Light and dark

Both themes use the same token names. The default follows the system; the user can override it (⌘K on
the web, settings in the app). Dark mode raises surfaces one step per layer instead of adding shadows.
The accent stays the same in both themes.

## Language

English is the default; German is built in. German strings are the source keys and the English texts
live in `shared/i18n-en.ts`, shared by web and app. The web UI follows the browser language and can be
switched in ⌘K; the app follows the device language. Texts the backend generates (card activity lines,
notification labels) follow `HERMES_UI_LANG`.

## Naming

The product is called **Hermes UI** everywhere a user sees a name: page title, PWA manifest,
Home Screen title, app name, icons. "Kanban" describes the layout, not the product.

## Checking a design change

`app/e2e/design-shots.spec.ts` screenshots Board and Skills & MCPs in every look (desktop 1440×900 and
phone 390×844, light and dark) when `SHOTS_DIR` is set; `layout.spec.ts` screenshots every tab at 1024,
1440 and 1920 px, at 1440 with the chat pane open and on a phone, light and dark (and checks the page
sizes without `SHOTS_DIR`); `home-unchanged.spec.ts`,
`inbox-automations.spec.ts` and `plugins.spec.ts` do the same for the inbox and plugins. Take them on
the base branch and on the change, in both engines, and compare:

```sh
cd app && npm run web:export
SHOTS_DIR=/tmp/shots-before npx playwright test   # on the base branch
SHOTS_DIR=/tmp/shots-after npx playwright test    # on the change
```

Running dots pulse and the inbox shows the real clock, so those pixels differ between runs anyway.

The screenshots of the layout are in `docs/images/layout/`: `<engine>-<scheme>-<size>-<tab>.png`
(`size` 1024, 1440, 1920, 1440-chat, phone; `tab` board, inbox, library, mails).

The comparison images of the Skills & MCPs redesign are in `docs/images/library/`:
`compare-<engine>-<form>-<scheme>-<screen>.png` (before left, after right; `board`, `library`,
`library-detail`), next to the current screenshots of the tab (`<engine>-<form>-<screen>.png`).

To check that a folder of components uses no raw colours:

```sh
grep -rnE '(bg|text|border|ring|fill|stroke)-(red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-[0-9]|#[0-9a-fA-F]{3,8}\b|rgba?\(|text-\[[0-9.]+px\]' app/src/components/library
```
