// Plugins (ADR 0015, docs/plugins.md): manifest, the declarative views a plugin returns (viewVersion 1)
// and the shapes of /api/plugins/*. Clients render views with their own components; no plugin code runs
// in a client. Unknown section types and unknown fields are ignored (a placeholder), never a crash.
// No runtime imports: node --test runs files that import this one as they are.

/** The view vocabulary this build renders. The backend refuses views newer than the client's. */
export const VIEW_VERSION = 1
/** The plugin API version of this backend (manifest `apiVersion`). */
export const PLUGIN_API_VERSION = 1

// ---------- tabs ----------

export type BuiltinTab = 'board' | 'inbox' | 'library'
/** A tab of the home screen: the built-in board and inbox, or a plugin's tab (`plugin:<id>` or `plugin:<id>.<tab>`). */
export type TabId = BuiltinTab | `plugin:${string}`

/** Plugin and tab ids: lower case, digits and dashes, starting with a letter. */
export const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{0,39}$/

/** The tab id of a plugin tab: `plugin:<id>` when the tab carries the plugin's id, else `plugin:<id>.<tab>`. */
export const pluginTabId = (plugin: string, tab: string): TabId => (tab === plugin ? `plugin:${plugin}` : `plugin:${plugin}.${tab}`)

/** `plugin:mails` → { plugin: 'mails', tab: 'mails' }; null for the built-in tabs and anything malformed. */
export function parsePluginTab(id: string | null | undefined): { plugin: string; tab: string } | null {
  const m = String(id || '').match(/^plugin:([a-z][a-z0-9-]{0,39})(?:\.([a-z][a-z0-9-]{0,39}))?$/)
  return m ? { plugin: m[1], tab: m[2] || m[1] } : null
}

// ---------- manifest ----------

/**
 * What a plugin may do, granted when it is switched on (default deny):
 * storage (own JSON files), inbox (entries in the inbox), push (notifications without content),
 * hermes.chat (start a visible Hermes chat), hermes.llm (a tool-less completion with Hermes' model, ctx.hermes.complete),
 * hermes.rpc:<companion> (call plugin.<companion>.* on the gateway),
 * net:<host> (https to that host, ctx.http.fetch), oauth (connect an account with the manifest's oauth block; ADR 0024).
 */
export type PluginCapability = 'storage' | 'inbox' | 'push' | 'oauth' | 'hermes.chat' | 'hermes.llm' | `hermes.rpc:${string}` | `net:${string}`

/** Shown only while other settings have these values (a value, or one of a list); the backend stores it either way. */
export type SettingWhen = Record<string, string | number | boolean | string[]>

/** One setting: a JSON-schema subset rendered as a form. `secret` values are write-only. */
export type SettingDef = {
  key: string
  type: 'string' | 'number' | 'boolean' | 'enum' | 'secret' | 'string[]'
  label: string
  description?: string
  default?: string | number | boolean | string[]
  /** enum: the choices. */
  options?: { value: string; label: string }[]
  /** number: bounds. */
  min?: number
  max?: number
  /** string: a multi-line field. */
  multiline?: boolean
  placeholder?: string
  when?: SettingWhen
}

/**
 * A manifest's OAuth 2.0 connection (capability `oauth`): authorization code with PKCE and a one-time state,
 * the redirect to the backend's loopback address, tokens kept by the backend. Every https host the backend
 * calls (token, revoke, account) must be a `net:<host>` capability too.
 */
export type OAuthDef = {
  provider: string
  authorizeUrl: string
  tokenUrl: string
  revokeUrl?: string
  /** Read after connecting to show "connected as …": a JSON GET with the token, `accountField` a path like emailAddress. */
  accountUrl?: string
  accountField?: string
  scopes: string[]
  pkce?: true
  /** The string setting with the client id, the secret setting with the client secret. */
  clientIdSetting: string
  clientSecretSetting?: string
  extraParams?: Record<string, string>
  when?: SettingWhen
}

/** The connection as a client sees it (GET /api/plugins): never a token. */
export type PluginOAuthStatus = {
  provider: string
  scopes: string[]
  clientConfigured: boolean
  connected: boolean
  account: string | null
  /** The grant is gone (revoked, expired): connect again. */
  needsReconnect: boolean
  error: string | null
  connectedAt: number | null
  /** Where the provider sends the browser back (the backend's loopback address). */
  redirectUri: string
  /** The connection block is shown only while these settings have these values. */
  when?: SettingWhen
}
/** Whether a `when` condition holds for these setting values (no condition: always). */
export function whenHolds(when: SettingWhen | undefined, values: Record<string, unknown>) {
  if (!when) return true
  return Object.entries(when).every(([k, v]) => (Array.isArray(v) ? v.includes(String(values[k])) : values[k] === v))
}

/** OAuth scopes as short names (a URL scope's path after /auth/: gmail.modify). */
export const scopeNames = (scopes: string[]) => scopes.map((s) => s.replace(/^https?:\/\/[^/]+\/(auth\/)?/, '')).join(', ')

/** POST /api/plugins/:id/oauth/start: the client opens `url`; the redirect lands on `redirectUri`. */
export type OAuthStart = { url: string; redirectUri: string; expiresAt: number; /** demo mode: nothing to open, it connects by itself */ demo?: boolean }

/** `columns`: the tab's own columns. Without them a board uses the board's columns (BOARD_COLUMNS). */
export type PluginTabDef = { id: string; label: string; view: 'board'; columns?: BoardColumnDef[] }

export type PluginManifest = {
  id: string
  name: string
  version: string
  apiVersion: number
  description?: string
  /** A lucide icon name from the clients' whitelist (unknown names fall back to a puzzle piece). */
  icon?: string
  capabilities: PluginCapability[]
  tabs: PluginTabDef[]
  settings?: SettingDef[]
  oauth?: OAuthDef
  /** Companion plugins this one needs in Hermes (informational; the plugin reports its own setup state). */
  requires?: { hermesPlugins?: string[] }
  /** Shown only with HERMES_UI_PLUGINS_DEV=on (the example plugin). */
  dev?: boolean
}

// ---------- catalog (GET /api/plugins) ----------

export type PluginState = 'off' | 'consent' | 'starting' | 'ok' | 'setup' | 'error'

export type PluginInfo = {
  id: string
  name: string
  version: string
  description: string
  icon: string
  enabled: boolean
  /** Requested by the manifest. */
  capabilities: PluginCapability[]
  /** Granted by the user when switching it on. A manifest asking for more waits for consent again (state 'consent'). */
  granted: PluginCapability[]
  state: PluginState
  /** Why: an error, the setup a plugin still needs, the capabilities waiting for consent. */
  message: string | null
  tabs: { id: TabId; tab: string; label: string; icon: string }[]
  settings: SettingDef[]
  /** Current values; secret keys appear as { configured: boolean }, never with their value. */
  values: Record<string, unknown>
  requires: { hermesPlugins: string[] }
  /** bundled: shipped in server/plugins/ (can only be switched off); installed: added by the user (ZIP or URL), removable. */
  source: PluginSource
  /** Installed plugins: where from (file name or URL) and when (ms). */
  installed?: { from: string; kind: 'zip' | 'url'; at: number } | null
  /** Plugins with an oauth block: the connection (connect / disconnect in its settings). */
  oauth?: PluginOAuthStatus
}

export type PluginSource = 'bundled' | 'installed'

/** One line of a plugin's log (GET /api/plugins/:id/logs, newest last, at most 200). */
export type PluginLogEntry = { at: number; level: 'info' | 'warn' | 'error'; message: string }

/**
 * POST /api/plugins/install: `{ file: { name, data } }` (a ZIP, base64) or `{ url }` (https: a ZIP, a GitHub
 * repository, release or tag page). Nothing runs yet: the package is unpacked into a staging folder and
 * checked; the answer describes it for the confirmation dialog. POST /api/plugins/install/confirm
 * `{ token, replace? }` installs it (switched off) and loads it without a restart.
 */
export type PluginInstallRequest = { file: { name: string; data: string } } | { url: string }
export type PluginStaged = {
  token: string
  expiresAt: number
  id: string
  name: string
  version: string
  description: string
  icon: string
  capabilities: PluginCapability[]
  /** With the oauth capability: which account it connects and what it asks for. */
  oauth?: { provider: string; scopes: string[] } | null
  requires: { hermesPlugins: string[] }
  tabs: { id: string; label: string }[]
  settings: number
  /** Where it comes from: the file name, or the URL as entered and the URL actually downloaded. */
  source: { kind: 'zip'; name: string } | { kind: 'url'; url: string; resolved: string }
  /** Packed size in bytes, number of files. */
  size: number
  files: number
  /** An installed plugin with the same id: confirming replaces it (an update). */
  existing: { version: string; enabled: boolean } | null
}
export type PluginInstallConfirm = { token: string; replace?: boolean }

export type PluginList = { plugins: PluginInfo[]; viewVersion: number; enabled: boolean }

/** PUT /api/plugins/:id. `consent` must list every capability of the manifest to switch a plugin on. */
export type PluginUpdate = {
  enabled?: boolean
  consent?: PluginCapability[]
  settings?: Record<string, unknown>
  /** A value sets the secret, null clears it. Never read back. */
  secrets?: Record<string, string | null>
}

// ---------- views (viewVersion 1) ----------

export type Tone = 'default' | 'info' | 'success' | 'warning' | 'danger' | 'muted'
export type Effect = 'none' | 'internal' | 'external'

/** A button: runs `action` of the item (or of the tab, on a board). */
export type ButtonDef = {
  action: string
  label: string
  style?: 'primary' | 'secondary' | 'destructive' | 'ghost'
  /** external = leaves this machine (send a mail, …): confirm + server approval; internal = changes plugin or provider state (reversible). */
  effect?: Effect
  /** Asked before an internal action runs; external actions always show the server's summary. */
  confirm?: { title: string; text?: string; confirmLabel?: string }
  icon?: string
  disabled?: boolean
  /** Shown below or as a tooltip, e.g. why a button is disabled. */
  hint?: string
}

export type BoardColumnDef = { id: string; label: string; tone?: Tone }
export type CardDef = {
  id: string
  column: string
  title: string
  subtitle?: string
  preview?: string
  badges?: { label: string; tone?: Tone }[]
  /** Unix seconds. */
  time?: number
  unread?: boolean
}

export type NoticeDef = { tone: Tone; title: string; text?: string; buttons?: ButtonDef[] }

/**
 * The board's own columns (shared/types.ts COLUMNS, ADR 0007), the default of every plugin board:
 * New (not looked at yet), Doing (work in progress), Waiting (your turn), Done (only by you).
 */
export const BOARD_COLUMNS: BoardColumnDef[] = [
  { id: 'new', label: 'New', tone: 'default' },
  { id: 'doing', label: 'Doing', tone: 'info' },
  { id: 'waiting', label: 'Waiting', tone: 'warning' },
  { id: 'done', label: 'Done', tone: 'success' },
]

export type BoardView = {
  viewVersion: number
  kind: 'board'
  /** Filled in by the backend: the view's own, else the manifest tab's, else BOARD_COLUMNS. */
  columns: BoardColumnDef[]
  /** True when the columns are the board's (BOARD_COLUMNS): clients draw them like the board. */
  boardColumns?: boolean
  cards: CardDef[]
  /** Allowed moves: column → target columns ('*' = any). Missing = cards cannot be moved, except on the board's columns, which move freely like the board. */
  moves?: Record<string, string[] | '*'>
  /** Tab-level buttons (POST …/tabs/:tab/actions/:action). */
  actions?: ButtonDef[]
  /** A setup hint or an error above the columns (e.g. an account to connect). */
  notice?: NoticeDef
  /** Unix seconds of the last sync, shown in the header. */
  updatedAt?: number
}

export type DraftValue = { to: string; cc: string; subject: string; body: string }

/** A checklist's value in an action's input (under the section's id): every item, ticked or not, with its feedback ('' when none). */
export type ChecklistValue = { items: Record<string, { checked: boolean; feedback: string }>; note: string }

/** The value a checklist starts with: the items ticked as the plugin says, no feedback. */
export function initialChecklist(s: { items: { id: string; checked?: boolean }[]; selectable?: boolean; defaultChecked?: boolean }): ChecklistValue {
  return { items: Object.fromEntries((s.items || []).map((it) => [it.id, { checked: s.selectable ? (it.checked ?? !!s.defaultChecked) : true, feedback: '' }])), note: '' }
}
/** Whether a checklist has inputs (and so needs an id): checkboxes, feedback fields or buttons of its own. */
export const checklistHasInput = (s: { selectable?: boolean; itemFeedback?: unknown; note?: unknown; buttons?: unknown[] }) => !!(s.selectable || s.itemFeedback || s.note || s.buttons?.length)

export type DetailSection =
  | { type: 'markdown'; id?: string; title?: string; text: string }
  | { type: 'facts'; id?: string; title?: string; items: { label: string; value: string }[] }
  | { type: 'messages'; id?: string; title?: string; collapsed?: boolean; messages: { id: string; from: string; to?: string; date?: number; text: string }[] }
  /**
   * A list of items. `selectable`: each item gets a checkbox (starting at `defaultChecked`, else unticked; an item's
   * `checked` wins), `itemFeedback` a small text field per item (folded until opened), `note` one text field for
   * the whole list, `buttons` run actions for the whole list. With any of these, `id` is required: every action's
   * input carries the list under it as ChecklistValue. Clients without these fields show the plain list.
   */
  | {
    type: 'checklist'; id?: string; title?: string
    items: { id: string; title: string; text?: string; button?: ButtonDef; checked?: boolean }[]
    selectable?: boolean
    defaultChecked?: boolean
    itemFeedback?: { label?: string; placeholder?: string }
    note?: { label?: string; placeholder?: string }
    buttons?: ButtonDef[]
  }
  /** Editable reply draft; its current value goes into every action's input under `id`. */
  | { type: 'draft'; id: string; title?: string; value: DraftValue; editable?: boolean }
  /** A text field bound to one action (its text goes into that action's input under `id`). */
  | { type: 'feedback'; id: string; title?: string; placeholder?: string; button: ButtonDef }
  | { type: 'buttons'; id?: string; buttons: ButtonDef[] }
  | { type: 'status'; id?: string; state: 'loading' | 'error' | 'info' | 'success'; text: string }
  | { type: 'notice'; id?: string; notice: NoticeDef }

export type DetailView = {
  viewVersion: number
  kind: 'detail'
  id: string
  title: string
  subtitle?: string
  /** The column the item is in (for the move menu). */
  column?: string
  /** Changes whenever the item changes; external approvals are bound to it. */
  revision: string
  sections: DetailSection[]
}

// ---------- actions ----------

/** POST …/actions/:action body: the values of the detail's inputs by section id, and an approval token once issued. */
export type ActionRequest = { input?: Record<string, unknown>; approval?: string }
export type Approval = { token: string; summary: string; details?: string; hash: string; expiresAt: number }
export type ActionResult =
  | { ok: true; message?: string; chat?: { sessionId: string }; view?: DetailView }
  | { ok: false; needsApproval: true; approval: Approval }

/** SSE `plugin`: something of a plugin changed; clients refetch what they show. */
export type PluginEvent = { plugin: string; type: 'items' | 'item' | 'status'; ids?: string[] }
