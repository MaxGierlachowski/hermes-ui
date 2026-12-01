// The library (Skills & MCPs tab): what GET /api/library and its actions return (server/src/library/).
// No secret ever appears here: MCP env and header values are key names with a "set" flag, secret-looking
// args and URL query values are masked as MASK.

export const MASK = '••••••'

export type TargetKind = 'hermes' | 'claude' | 'codex'
export type LibraryTarget = {
  id: string
  kind: TargetKind
  label: string
  profile: string | null
  provider: string | null
  /** Off in Paseo (a disabled provider): listed as an optional target. */
  enabled: boolean
  writable: boolean
  root: string
  skillsDir: string
  mcpFile: string
  /** The config file does not parse (its servers are missing from the view). */
  error: string | null
}

/** A copy's state compared with the item's reference (the last UI edit, else the newest copy). */
export type CopyStatus = 'same' | 'different' | 'missing' | 'disabled'

type RowBase = {
  name: string
  /** In the manifest: the targets it should be on ("always synced"). */
  managed: boolean
  targetSet: string[] | null
  resolved: string[]
  autoSync: boolean
  mode: 'copy' | 'symlink'
  /** Target whose copy is the reference. */
  ref: string | null
  outOfSync: boolean
  status: Record<string, CopyStatus>
  differs: Record<string, boolean>
}

export type SkillCopy = {
  enabled: boolean
  linked: boolean
  linkTarget: string | null
  category: string | null
  files: number
  size: number
  mtimeMs: number
  hash: string
  problem: string | null
  title: string
  description: string
}
export type SkillRow = RowBase & { kind: 'skill'; description: string; category: string | null; copies: Record<string, SkillCopy> }

export type KeyView = { key: string; set: boolean; ref: string | null }
export type McpTransport = 'stdio' | 'http' | 'sse'
export type McpView = {
  name: string
  transport: McpTransport
  command: string | null
  args: string[]
  cwd: string | null
  url: string | null
  env: KeyView[]
  headers: KeyView[]
  enabled: boolean
  tools: { include: string[] | null; exclude: string[] | null }
}
export type McpRow = RowBase & { kind: 'mcp'; transport: McpTransport; summary: string; copies: Record<string, McpView> }

export type LibraryInventory = { rev: number; targets: LibraryTarget[]; skills: SkillRow[]; mcps: McpRow[]; hermesCli: boolean }

/** One target in a sync preview. */
export type SyncChange = {
  target: string
  action: 'create' | 'update' | 'same' | 'skip'
  note?: string
  notes?: string[]
  linked?: boolean
  files?: { path: string; change: 'added' | 'removed' | 'changed' }[]
  /** Unified-diff lines: ' ' same, '-' removed, '+' added, '@@' skipped. */
  diff?: string[]
}
export type SyncPlan = { source: string; mode?: 'copy' | 'symlink'; changes: SyncChange[] }

export type SkillDetail = {
  name: string
  target: string
  linked: boolean
  linkTarget: string | null
  enabled: boolean
  category: string | null
  files: { path: string; size: number }[]
  skillMd: string | null
}

/** Form input for an MCP server; a pair without `value` keeps the stored value (write-only). */
export type McpInput = {
  transport: McpTransport
  command?: string
  args?: string[]
  cwd?: string | null
  url?: string
  env?: { key: string; value?: string }[]
  headers?: { key: string; value?: string }[]
  tools?: { include?: string[]; exclude?: string[] }
}

export type McpTestResult = { ok: boolean; tools: { name: string; description: string }[]; error: string | null; ms: number; via: 'hermes' | 'handshake' }
export type ActionResult = { ok: boolean; undo?: string | null; synced?: string[] }

/** Target groups a set may hold besides target ids: new targets of that kind join automatically. */
export const TARGET_GROUPS = ['all', 'kind:hermes', 'kind:claude', 'kind:codex'] as const

type Translate = (key: string, vars?: Record<string, string | number>) => string
const fill: Translate = (k, v = {}) => k.replace(/\{(\w+)\}/g, (_, x) => String(v[x] ?? ''))

/**
 * Frontmatter check of a SKILL.md, the same rules as the server (server/src/library/skills.mjs). The
 * messages are the UI's German source strings; pass the app's `t` to get them in the user's language.
 */
export function skillProblems(text: string, folder?: string, t: Translate = fill): string[] {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)
  if (!m) return [t('Frontmatter fehlt (--- name / description ---)')]
  const field = (k: string) => m[1].match(new RegExp(`^${k}:\\s*(.*)$`, 'm'))?.[1]?.trim().replace(/^["']|["']$/g, '') ?? ''
  const out: string[] = []
  const name = field('name')
  const description = field('description')
  if (!name) out.push(t('Im Frontmatter fehlt name'))
  else if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) out.push(t('name: nur Buchstaben, Ziffern, - _ . (höchstens 64)'))
  else if (folder && name !== folder) out.push(t('name „{name}“ passt nicht zum Ordner „{folder}“', { name, folder }))
  if (!description) out.push(t('Im Frontmatter fehlt description'))
  else if (description.length > 1024) out.push(t('description ist länger als 1024 Zeichen'))
  return out
}

/** Search over name, description, command / URL and category. */
export function matchesQuery(row: SkillRow | McpRow, q: string) {
  const s = q.trim().toLowerCase()
  if (!s) return true
  const hay = row.kind === 'skill' ? [row.name, row.description, row.category ?? ''] : [row.name, row.summary, row.transport]
  return hay.some((x) => x.toLowerCase().includes(s))
}

/**
 * Line diff (LCS) as unified-diff lines: ' ' same, '-' removed, '+' added, with `context` unchanged lines
 * around changes and '@@' where unchanged lines were left out. Large inputs: all removed, then all added.
 */
export function lineDiff(a: string, b: string, { context = 3 } = {}) {
  const A = String(a ?? '').split('\n')
  const B = String(b ?? '').split('\n')
  let ops: [string, string][]
  if (A.length * B.length > 4_000_000) {
    ops = [...A.map((l): [string, string] => ['-', l]), ...B.map((l): [string, string] => ['+', l])]
  } else {
    const n = A.length, m = B.length
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    ops = []
    let i = 0, j = 0
    while (i < n && j < m) {
      if (A[i] === B[j]) { ops.push([' ', A[i]]); i++; j++ } else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push(['-', A[i++]]); else ops.push(['+', B[j++]])
    }
    while (i < n) ops.push(['-', A[i++]])
    while (j < m) ops.push(['+', B[j++]])
  }
  const keep = new Array(ops.length).fill(false)
  ops.forEach(([k], idx) => { if (k !== ' ') for (let d = -context; d <= context; d++) if (ops[idx + d]) keep[idx + d] = true })
  const lines: string[] = []
  let skipped = false
  ops.forEach(([k, l], idx) => {
    if (keep[idx]) { lines.push(`${k}${l}`); skipped = false } else if (!skipped) { lines.push('@@'); skipped = true }
  })
  return { lines, added: ops.filter(([k]) => k === '+').length, removed: ops.filter(([k]) => k === '-').length }
}
