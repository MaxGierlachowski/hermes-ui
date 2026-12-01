// Demo mode's stand-in for /api/library (server/src/library/): made-up targets, skills and MCP servers
// with neutral names, kept in memory. It answers the same paths with the same shapes, including drift,
// sync previews, undo and masked secrets, so the tab works (and is tested) without a backend.
import type { CopyStatus, LibraryInventory, LibraryTarget, McpInput, McpRow, McpView, SkillCopy, SkillRow, SyncChange } from '@shared/library'
import { lineDiff, MASK } from '@shared/library'

type Skill = { files: Record<string, string>; enabled: boolean; linked: boolean; category: string | null; mtimeMs: number }
type Server = { transport: 'stdio' | 'http' | 'sse'; command: string | null; args: string[]; env: Record<string, string>; url: string | null; headers: Record<string, string>; enabled: boolean; tools: { include?: string[]; exclude?: string[] } }
type Item = { targets: string[]; hash: string; autoSync: boolean; mode: 'copy' | 'symlink' }
type Data = { skills: Record<string, Record<string, Skill>>; mcps: Record<string, Record<string, Server>>; items: Record<string, Item> }
type Res = { status: number; body: unknown }

const TARGETS: LibraryTarget[] = [
  { id: 'hermes', kind: 'hermes', label: 'Hermes', profile: null, provider: null, enabled: true, writable: true, root: '~/.hermes', skillsDir: '~/.hermes/skills', mcpFile: '~/.hermes/config.yaml', error: null },
  { id: 'hermes:work', kind: 'hermes', label: 'Hermes · work', profile: 'work', provider: null, enabled: true, writable: true, root: '~/.hermes/profiles/work', skillsDir: '~/.hermes/profiles/work/skills', mcpFile: '~/.hermes/profiles/work/config.yaml', error: null },
  { id: 'claude', kind: 'claude', label: 'Claude Code', profile: null, provider: 'claude', enabled: true, writable: true, root: '~/.claude', skillsDir: '~/.claude/skills', mcpFile: '~/.claude.json', error: null },
  { id: 'claude:research', kind: 'claude', label: 'Claude (Research)', profile: null, provider: 'claude-research', enabled: true, writable: true, root: '~/.claude-research', skillsDir: '~/.claude-research/skills', mcpFile: '~/.claude-research/.claude.json', error: null },
  { id: 'codex', kind: 'codex', label: 'Codex', profile: null, provider: 'codex', enabled: false, writable: true, root: '~/.codex', skillsDir: '~/.codex/skills', mcpFile: '~/.codex/config.toml', error: null },
]

const md = (name: string, description: string, body: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${body}\n`
const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(16).padStart(8, '0') }
const skillHash = (s: Skill) => hash(JSON.stringify(Object.entries(s.files).sort(([a], [b]) => a.localeCompare(b))))
const portable = (m: Server) => ({ transport: m.transport, command: m.command, args: m.args, env: Object.fromEntries(Object.entries(m.env).sort()), url: m.url, headers: Object.fromEntries(Object.entries(m.headers).sort()) })
const mcpHash = (m: Server) => hash(JSON.stringify(portable(m)))
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x))
const SECRET_FLAG = /token|secret|key|auth|pass/i

function build(): Data {
  const T = Date.now()
  const sk = (files: Record<string, string>, p: Partial<Skill> = {}): Skill => ({ files, enabled: true, linked: false, category: null, mtimeMs: T - 86_400_000, ...p })
  const brainstorm = md('brainstorming', 'Turns a vague idea into options: divergent questions first, then a short list with trade-offs.', '## Steps\n\n1. Restate the goal in one sentence\n2. Ask three questions that widen the space\n3. List 5–7 options, one line each\n4. Pick two and compare them')
  const pdf = md('pdf', 'Read, split, merge and fill PDF files; extracts text and tables for analysis.', '## Tools\n\n- `pdftotext` for text\n- `qpdf` to split and merge\n\n## Notes\n\nScanned pages need OCR first.')
  const release = md('release-notes', 'Writes release notes from merged pull requests, grouped into features, fixes and chores.', '## Steps\n\n1. List merged PRs since the last tag\n2. Group them\n3. Write one line per change, user-facing words')
  return {
    skills: {
      brainstorming: {
        hermes: sk({ 'SKILL.md': brainstorm, 'references/methods.md': '- Six thinking hats\n- SCAMPER\n- Crazy eights\n' }, { category: 'creative', mtimeMs: T - 3_600_000 }),
        'hermes:work': sk({ 'SKILL.md': md('brainstorming', 'Generates ideas for a topic.', '## Steps\n\n1. List ideas\n2. Pick one') }, { category: 'creative', mtimeMs: T - 20 * 86_400_000 }),
        claude: sk({ 'SKILL.md': brainstorm, 'references/methods.md': '- Six thinking hats\n- SCAMPER\n- Crazy eights\n' }, { linked: true, mtimeMs: T - 3_600_000 }),
      },
      pdf: { hermes: sk({ 'SKILL.md': pdf }, { category: 'documents' }), claude: sk({ 'SKILL.md': pdf }) },
      'release-notes': { hermes: sk({ 'SKILL.md': release }, { category: 'software-development' }), 'hermes:work': sk({ 'SKILL.md': release }, { category: 'software-development' }), claude: sk({ 'SKILL.md': release }) },
      'code-review': {
        claude: sk({ 'SKILL.md': md('code-review', 'Reviews a diff for correctness, naming and missing tests; answers with a short list ordered by severity.', '## Checklist\n\n- Does it do what the PR says?\n- Edge cases and errors\n- Tests for the new paths') }),
        'claude:research': sk({ 'SKILL.md': md('code-review', 'Reviews a diff for correctness, naming and missing tests; answers with a short list ordered by severity.', '## Checklist\n\n- Does it do what the PR says?\n- Edge cases and errors\n- Tests for the new paths') }),
      },
      'weekly-report': { hermes: sk({ 'SKILL.md': md('weekly-report', 'Summarises the week from chats, commits and calendar into five bullet points.', '## Output\n\nFive bullets, then "Next week".') }, { category: 'productivity' }), 'hermes:work': sk({ 'SKILL.md': md('weekly-report', 'Summarises the week from chats, commits and calendar into five bullet points.', '## Output\n\nFive bullets, then "Next week".') }, { category: 'productivity', enabled: false }) },
      'frontend-design': { claude: sk({ 'SKILL.md': md('frontend-design', 'Guidance for distinctive, intentional UI: type scale, spacing, colour, and states before polish.', '## Principles\n\n- One accent colour\n- A spacing scale\n- Empty, loading and error states first') }) },
    },
    mcps: {
      github: {
        hermes: { transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'demo-not-a-real-token' }, url: null, headers: {}, enabled: true, tools: {} },
        claude: { transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'demo-not-a-real-token' }, url: null, headers: {}, enabled: true, tools: {} },
        'claude:research': { transport: 'stdio', command: 'npx', args: ['@modelcontextprotocol/server-github@0.5'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'demo-not-a-real-token' }, url: null, headers: {}, enabled: true, tools: {} },
      },
      filesystem: { claude: { transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '~/projects'], env: {}, url: null, headers: {}, enabled: true, tools: {} } },
      time: {
        hermes: { transport: 'stdio', command: 'uvx', args: ['mcp-server-time'], env: {}, url: null, headers: {}, enabled: true, tools: {} },
        'hermes:work': { transport: 'stdio', command: 'uvx', args: ['mcp-server-time'], env: {}, url: null, headers: {}, enabled: true, tools: {} },
      },
      'docs-search': {
        hermes: { transport: 'http', command: null, args: [], env: {}, url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer demo-not-a-real-token' }, enabled: true, tools: { include: ['search', 'fetch_page'] } },
        claude: { transport: 'http', command: null, args: [], env: {}, url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer demo-not-a-real-token' }, enabled: false, tools: {} },
      },
      playwright: {
        claude: { transport: 'stdio', command: 'npx', args: ['@playwright/mcp@latest'], env: {}, url: null, headers: {}, enabled: true, tools: {} },
        'claude:research': { transport: 'stdio', command: 'npx', args: ['@playwright/mcp@latest'], env: {}, url: null, headers: {}, enabled: true, tools: {} },
      },
    },
    items: {
      'skill:pdf': { targets: ['hermes', 'claude'], hash: '', autoSync: false, mode: 'copy' },
      'skill:release-notes': { targets: ['kind:hermes', 'claude'], hash: '', autoSync: true, mode: 'copy' },
      'mcp:time': { targets: ['kind:hermes'], hash: '', autoSync: false, mode: 'copy' },
    },
  }
}

const TOOLS: Record<string, { name: string; description: string }[]> = {
  github: [{ name: 'search_repositories', description: 'Search for GitHub repositories' }, { name: 'create_issue', description: 'Create a new issue in a repository' }, { name: 'get_pull_request', description: 'Get the details of a pull request' }],
  time: [{ name: 'get_current_time', description: 'Current time in a time zone' }, { name: 'convert_time', description: 'Convert a time between time zones' }],
  filesystem: [{ name: 'read_file', description: 'Read a file' }, { name: 'list_directory', description: 'List a directory' }],
}

const maskArg = (a: string, prev?: string) => (prev && /^--?\w*(token|key|secret)/i.test(prev)) || /^(ghp|sk|glpat)[-_]/.test(a) ? MASK : a
const keys = (o: Record<string, string>) => Object.entries(o).map(([key, v]) => ({ key, set: v !== '', ref: v.match(/^\$\{([A-Z0-9_]+)\}$/)?.[1] ?? null }))
const view = (name: string, m: Server): McpView => ({ name, transport: m.transport, command: m.command, args: m.args.map((a, i) => maskArg(a, m.args[i - 1])), cwd: null, url: m.url, env: keys(m.env), headers: keys(m.headers), enabled: m.enabled, tools: { include: m.tools.include ?? null, exclude: m.tools.exclude ?? null } })

export class DemoLibrary {
  private d = build()
  private undos = new Map<string, Data>()
  private rev = 1
  private n = 0
  constructor(private emit: (event: string, data: unknown) => void) {
    for (const [key, item] of Object.entries(this.d.items)) {
      const [kind, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)]
      const first = Object.values(kind === 'skill' ? this.d.skills[name] : this.d.mcps[name])[0]
      item.hash = kind === 'skill' ? skillHash(first as Skill) : mcpHash(first as Server)
    }
  }

  private resolve(set: string[]) {
    const ids = new Set<string>()
    for (const s of set) {
      if (s === 'all') TARGETS.forEach((t) => ids.add(t.id))
      else if (s.startsWith('kind:')) TARGETS.filter((t) => t.kind === s.slice(5)).forEach((t) => ids.add(t.id))
      else if (TARGETS.some((t) => t.id === s)) ids.add(s)
    }
    return [...ids]
  }
  private row<C>(kind: 'skill' | 'mcp', name: string, copies: Record<string, C>, h: (c: C) => string, enabled: (c: C) => boolean, mtime: (c: C) => number) {
    const item = this.d.items[`${kind}:${name}`]
    const set = item ? this.resolve(item.targets) : []
    const present = Object.entries(copies).sort(([, a], [, b]) => mtime(b) - mtime(a))
    const refHash = item && present.some(([, c]) => h(c) === item.hash) ? item.hash : present[0] ? h(present[0][1]) : null
    const status: Record<string, CopyStatus> = {}
    for (const t of TARGETS) { const c = copies[t.id]; status[t.id] = !c ? 'missing' : !enabled(c) ? 'disabled' : h(c) === refHash ? 'same' : 'different' }
    const hashes = new Set(present.map(([, c]) => h(c)))
    return {
      name, managed: !!item, targetSet: item?.targets ?? null, resolved: set, autoSync: !!item?.autoSync, mode: item?.mode ?? 'copy' as const,
      ref: present.find(([, c]) => h(c) === refHash)?.[0] ?? null,
      outOfSync: item ? set.some((id) => !copies[id] || h(copies[id]) !== refHash) : hashes.size > 1,
      status, differs: Object.fromEntries(present.map(([id, c]) => [id, h(c) !== refHash])),
    }
  }
  inventory(): LibraryInventory {
    const skills: SkillRow[] = Object.entries(this.d.skills).filter(([, c]) => Object.keys(c).length).map(([name, copies]) => {
      const r = this.row('skill', name, copies, skillHash, (c) => c.enabled, (c) => c.mtimeMs)
      const main = copies[r.ref ?? ''] ?? Object.values(copies)[0]
      const desc = (s: Skill) => s.files['SKILL.md'].match(/^description:\s*(.*)$/m)?.[1] ?? ''
      return {
        ...r, kind: 'skill' as const, description: desc(main), category: main.category,
        copies: Object.fromEntries(Object.entries(copies).map(([id, c]): [string, SkillCopy] => [id, {
          enabled: c.enabled, linked: c.linked, linkTarget: c.linked ? `~/shared-skills/${name}` : null, category: c.category, files: Object.keys(c.files).length,
          size: Object.values(c.files).reduce((n, f) => n + f.length, 0), mtimeMs: c.mtimeMs, hash: skillHash(c), problem: null, title: name, description: desc(c),
        }])),
      }
    }).sort((a, b) => a.name.localeCompare(b.name))
    const mcps: McpRow[] = Object.entries(this.d.mcps).filter(([, c]) => Object.keys(c).length).map(([name, copies]) => {
      const r = this.row('mcp', name, copies, mcpHash, (c) => c.enabled, () => 0)
      const main = copies[r.ref ?? ''] ?? Object.values(copies)[0]
      return { ...r, kind: 'mcp' as const, transport: main.transport, summary: main.transport === 'stdio' ? [main.command, ...main.args].join(' ') : main.url ?? '', copies: Object.fromEntries(Object.entries(copies).map(([id, m]) => [id, view(name, m)])) }
    }).sort((a, b) => a.name.localeCompare(b.name))
    return { rev: this.rev, targets: TARGETS, skills, mcps, hermesCli: true }
  }

  private changed() {
    this.rev++
    this.emit('library', { rev: this.rev, reason: 'demo' })
  }
  /** A snapshot for undo, then the change; returns the undo id. */
  private tx(fn: () => void) {
    const before = clone(this.d)
    fn()
    const id = `demo-undo-${++this.n}`
    this.undos.set(id, before)
    this.changed()
    return id
  }
  private target(id: unknown) { const t = TARGETS.find((x) => x.id === id); if (!t) throw Object.assign(new Error(`unknown target ${String(id)}`), { status: 404 }); return t }
  private problems(text: string, name?: string) {
    const fm = text.match(/^---\n([\s\S]*?)\n---/)
    if (!fm) return ['missing frontmatter (--- name / description ---)']
    const out: string[] = []
    const n = fm[1].match(/^name:\s*(.*)$/m)?.[1]?.trim()
    if (!n) out.push('frontmatter needs a name')
    else if (name && n !== name) out.push(`name "${n}" differs from the folder "${name}"`)
    if (!fm[1].match(/^description:\s*\S/m)) out.push('frontmatter needs a description')
    return out
  }
  private copySkill(name: string, src: string, dests: string[], mode: 'copy' | 'symlink') {
    const s = this.d.skills[name][src]
    for (const id of dests) {
      if (id === src) continue
      const prev = this.d.skills[name][id]
      this.d.skills[name][id] = { ...clone(s), enabled: prev?.enabled ?? true, linked: mode === 'symlink' || !!prev?.linked, category: this.target(id).kind === 'hermes' ? s.category ?? prev?.category ?? null : null, mtimeMs: Date.now() }
    }
  }
  private parsePaste(text: string, name?: string): [string, Server][] {
    let data: any
    const s = text.trim()
    for (const c of [s, `{${s}}`]) { try { data = JSON.parse(c); break } catch { data = null } }
    if (!data || typeof data !== 'object') throw Object.assign(new Error('not a JSON MCP config'), { status: 400 })
    const map = data.mcpServers ?? data
    const toServer = (c: any): Server => ({
      transport: c.type === 'sse' ? 'sse' : c.url && !c.command ? 'http' : 'stdio', command: c.command ?? null, args: (c.args ?? []).map(String),
      env: Object.fromEntries(Object.entries(c.env ?? {}).map(([k, v]) => [k, String(v)])), url: c.url ?? null,
      headers: Object.fromEntries(Object.entries(c.headers ?? {}).map(([k, v]) => [k, String(v)])), enabled: true, tools: {},
    })
    if ('command' in map || 'url' in map) {
      if (!name) throw Object.assign(new Error('a single server config: give it a name'), { status: 400 })
      return [[name, toServer(map)]]
    }
    const out = Object.entries(map).filter(([, c]: [string, any]) => c && typeof c === 'object' && ('command' in c || 'url' in c)).map(([n, c]): [string, Server] => [n, toServer(c)])
    if (!out.length) throw Object.assign(new Error('no MCP server found in the pasted config'), { status: 400 })
    return out
  }
  private fromInput(input: McpInput, prev?: Server): Server {
    const pairs = (rows: McpInput['env'], old: Record<string, string> = {}) => Object.fromEntries((rows ?? []).filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value ?? old[r.key.trim()] ?? '']))
    const args = (input.args ?? []).map((a, i) => (a.includes(MASK) && prev ? prev.args[i] : a))
    if (input.transport === 'stdio' && !input.command?.trim()) throw Object.assign(new Error('command is required'), { status: 400 })
    if (input.transport !== 'stdio' && !/^https?:\/\//.test(input.url ?? '')) throw Object.assign(new Error('url must be an http(s) URL'), { status: 400 })
    return input.transport === 'stdio'
      ? { transport: 'stdio', command: input.command!.trim(), args, env: pairs(input.env, prev?.env), url: null, headers: {}, enabled: prev?.enabled ?? true, tools: input.tools ?? prev?.tools ?? {} }
      : { transport: input.transport, command: null, args: [], env: {}, url: input.url!.trim(), headers: pairs(input.headers, prev?.headers), enabled: prev?.enabled ?? true, tools: input.tools ?? prev?.tools ?? {} }
  }

  /** Answers a /api/library request, or null for other paths. */
  handle(p: string, method: string, body: any, params: URLSearchParams): Res | null {
    if (p !== '/api/library' && !p.startsWith('/api/library/')) return null
    try { return this.route(p, method, body, params) } catch (err: any) { return { status: err.status ?? 500, body: { error: err.message } } }
  }
  private route(p: string, method: string, b: any, params: URLSearchParams): Res {
    const ok = (body: unknown = { ok: true }) => ({ status: 200, body })
    const d = this.d
    let m: RegExpMatchArray | null
    if (p === '/api/library') return ok(this.inventory())
    if (p === '/api/library/template') { const n = params.get('name') || 'my-skill'; return ok({ skillMd: md(n, 'What this skill does and when to use it (one or two sentences).', '## When to use\n\n- …\n\n## Steps\n\n1. …') }) }
    if (p === '/api/library/sources') return ok({ sources: [{ id: 'paste', kind: 'skill', available: true }, { id: 'upload', kind: 'skill', available: true }, { id: 'git', kind: 'skill', available: true }, { id: 'registry', kind: 'skill', available: true }, { id: 'paste', kind: 'mcp', available: true }] })
    if (p === '/api/library/registry') {
      const q = (params.get('q') || '').toLowerCase()
      const all = [{ id: 'official/skills/changelog', name: 'changelog', description: 'Keeps CHANGELOG.md in the Keep a Changelog format.', source: 'official' }, { id: 'official/skills/diagram', name: 'diagram', description: 'Draws architecture diagrams as Mermaid.', source: 'official' }, { id: 'community/skills/meeting-notes', name: 'meeting-notes', description: 'Turns a transcript into decisions and action items.', source: 'community' }]
      return ok({ results: all.filter((r) => !q || r.name.includes(q) || r.description.toLowerCase().includes(q)) })
    }
    if (p === '/api/library/undo') {
      const snap = this.undos.get(String(b.id))
      if (!snap) return { status: 404, body: { error: 'nothing to undo (expired?)' } }
      this.undos.delete(String(b.id))
      this.d = snap
      this.changed()
      return ok({ ok: true })
    }

    // ---- skills ----
    if (p === '/api/library/skills' && method === 'POST') return ok(this.createSkill(String(b.name || ''), String(b.skillMd || ''), b.targets ?? [], b.category ?? null, b.mode ?? 'copy', b.files))
    if (p === '/api/library/skills/import') {
      let name: string, text: string, files: Record<string, string> = {}
      if (b.source === 'git') {
        name = String(b.url || '').replace(/\.git$/, '').split('/').filter(Boolean).pop() || 'imported-skill'
        text = md(name, `Imported from ${String(b.url)}.`, '## Steps\n\n1. …')
      } else if (b.source === 'registry') {
        name = String(b.id || '').split('/').pop() || 'skill'
        text = md(name, 'Installed from the registry.', '## Steps\n\n1. …')
      } else if (Array.isArray(b.files)) {
        const md0 = b.files.find((f: any) => String(f.path).endsWith('SKILL.md'))
        if (!md0) return { status: 400, body: { error: 'no SKILL.md in the upload' } }
        const prefix = String(md0.path).slice(0, -'SKILL.md'.length)
        text = md0.text ?? atob(md0.base64 ?? '')
        name = text.match(/^name:\s*(.*)$/m)?.[1]?.trim() || prefix.split('/').filter(Boolean).pop() || 'skill'
        for (const f of b.files) if (String(f.path).startsWith(prefix) && f.path !== md0.path) files[String(f.path).slice(prefix.length)] = f.text ?? atob(f.base64 ?? '')
      } else if (b.zip) return { status: 400, body: { error: 'zip import is not part of the demo' } }
      else { text = String(b.skillMd || ''); name = text.match(/^name:\s*(.*)$/m)?.[1]?.trim() || '' }
      return ok({ ...this.createSkill(name, text, b.targets ?? [], null, 'copy', files), name })
    }
    if ((m = p.match(/^\/api\/library\/skills\/([^/]+)\/(enabled|sync|file)$/))) {
      const name = decodeURIComponent(m[1])
      const copies = d.skills[name]
      if (!copies) return { status: 404, body: { error: `${name} not found` } }
      if (m[2] === 'file') { const c = copies[params.get('target') ?? '']; const f = c?.files[params.get('path') ?? '']; return f == null ? { status: 404, body: { error: 'not found' } } : ok({ path: params.get('path'), size: f.length, binary: false, text: f }) }
      if (m[2] === 'enabled') { this.target(b.target); return ok({ ok: true, undo: this.tx(() => { copies[b.target].enabled = !!b.enabled }) }) }
      const src = copies[b.source]
      if (!src) return { status: 404, body: { error: `${name} is not in ${b.source}` } }
      const dests: string[] = (b.targets ?? []).filter((id: string) => id !== b.source)
      if (b.dryRun) {
        return ok({ source: b.source, mode: b.mode ?? 'copy', changes: dests.map((id): SyncChange => {
          const prev = copies[id]
          if (prev && skillHash(prev) === skillHash(src)) return { target: id, action: 'same' }
          const paths = [...new Set([...Object.keys(prev?.files ?? {}), ...Object.keys(src.files)])].sort()
          return { target: id, action: prev ? 'update' : 'create', linked: !!prev?.linked, files: paths.map((f) => ({ path: f, change: !prev?.files[f] ? 'added' as const : !src.files[f] ? 'removed' as const : prev.files[f] === src.files[f] ? null : 'changed' as const })).filter((f): f is { path: string; change: 'added' | 'removed' | 'changed' } => !!f.change), diff: lineDiff(prev?.files['SKILL.md'] ?? '', src.files['SKILL.md']).lines }
        }) })
      }
      return ok({ ok: true, undo: this.tx(() => {
        this.copySkill(name, b.source, dests, b.mode ?? 'copy')
        const key = `skill:${name}`
        d.items[key] = { targets: [...new Set([...(d.items[key]?.targets ?? []), b.source, ...dests])], hash: skillHash(src), autoSync: !!d.items[key]?.autoSync, mode: b.mode ?? d.items[key]?.mode ?? 'copy' }
      }) })
    }
    if ((m = p.match(/^\/api\/library\/skills\/([^/]+)$/))) {
      const name = decodeURIComponent(m[1])
      const copies = d.skills[name]
      if (!copies) return { status: 404, body: { error: `${name} not found` } }
      if (method === 'GET') {
        const c = copies[params.get('target') ?? '']
        if (!c) return { status: 404, body: { error: `${name} is not in ${params.get('target')}` } }
        return ok({ name, target: params.get('target'), linked: c.linked, linkTarget: c.linked ? `~/shared-skills/${name}` : null, enabled: c.enabled, category: c.category, files: Object.entries(c.files).map(([path, f]) => ({ path, size: f.length })), skillMd: c.files['SKILL.md'] })
      }
      if (method === 'PUT') {
        const c = copies[b.target]
        if (!c) return { status: 404, body: { error: `${name} is not in ${b.target}` } }
        const text = b.files?.['SKILL.md']
        if (typeof text === 'string') { const pr = this.problems(text); if (pr.length) return { status: 400, body: { error: `SKILL.md: ${pr.join('; ')}` } } }
        const item = d.items[`skill:${name}`]
        const synced = item ? this.resolve(item.targets).filter((id) => id !== b.target) : []
        return ok({ ok: true, synced, undo: this.tx(() => {
          for (const [f, v] of Object.entries(b.files ?? {})) { if (v == null) delete c.files[f]; else c.files[f] = String(v) }
          c.mtimeMs = Date.now()
          if (item) { this.copySkill(name, b.target, synced, item.mode); item.hash = skillHash(c) }
        }) })
      }
      if (method === 'DELETE') {
        const ids = (params.get('targets') || '').split(',').filter(Boolean)
        return ok({ ok: true, undo: this.tx(() => {
          for (const id of ids) delete copies[id]
          const key = `skill:${name}`
          if (d.items[key]) { const left = this.resolve(d.items[key].targets).filter((id) => !ids.includes(id)); if (left.length) d.items[key].targets = left; else delete d.items[key] }
          if (!Object.keys(copies).length) delete d.skills[name]
        }) })
      }
    }

    // ---- MCP servers ----
    if (p === '/api/library/mcps' && method === 'POST') {
      const ids = this.resolve(b.targets ?? [])
      if (!ids.length) return { status: 400, body: { error: 'no known target selected' } }
      const servers = b.paste != null ? this.parsePaste(String(b.paste), b.name) : [[String(b.name || ''), this.fromInput(b.input)] as [string, Server]]
      for (const [n] of servers) if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(n)) return { status: 400, body: { error: `invalid server name: "${n}"` } }
      const clash = servers.flatMap(([n]) => ids.filter((id) => d.mcps[n]?.[id]).map((id) => `${n} (${this.target(id).label})`))
      if (clash.length) return { status: 409, body: { error: `exists already: ${clash.join(', ')}` } }
      return ok({ ok: true, names: servers.map(([n]) => n), targets: ids, undo: this.tx(() => {
        for (const [n, s] of servers) { d.mcps[n] ||= {}; for (const id of ids) d.mcps[n][id] = clone(s); d.items[`mcp:${n}`] = { targets: b.targets, hash: mcpHash(s), autoSync: false, mode: 'copy' } }
      }) })
    }
    if ((m = p.match(/^\/api\/library\/mcps\/([^/]+)\/(enabled|sync|test)$/))) {
      const name = decodeURIComponent(m[1])
      const copies = d.mcps[name]
      if (!copies) return { status: 404, body: { error: `${name} not found` } }
      if (m[2] === 'test') {
        const c = copies[b.target]
        if (c?.transport !== 'stdio') return ok({ ok: false, tools: [], error: 'connect: fetch failed (demo: no network)', ms: 1200, via: 'handshake' })
        return ok({ ok: true, tools: TOOLS[name] ?? [{ name: 'ping', description: 'Answers pong' }], error: null, ms: 840, via: this.target(b.target).kind === 'hermes' ? 'hermes' : 'handshake' })
      }
      if (m[2] === 'enabled') return ok({ ok: true, undo: this.tx(() => { copies[b.target].enabled = !!b.enabled }) })
      const src = copies[b.source]
      const dests: string[] = (b.targets ?? []).filter((id: string) => id !== b.source)
      const show = (x?: Server) => (x ? JSON.stringify({ ...portable(x), args: x.args.map((a, i) => maskArg(a, x.args[i - 1])), env: Object.fromEntries(Object.keys(x.env).map((k) => [k, MASK])), headers: Object.fromEntries(Object.keys(x.headers).map((k) => [k, MASK])) }, null, 2) : '')
      if (b.dryRun) return ok({ source: b.source, changes: dests.map((id): SyncChange => (copies[id] && mcpHash(copies[id]) === mcpHash(src) ? { target: id, action: 'same' } : { target: id, action: copies[id] ? 'update' : 'create', notes: this.target(id).kind === 'claude' && src.tools.include ? ['tool filters are not supported by Claude Code and are left out'] : [], diff: lineDiff(show(copies[id]), show(src)).lines })) })
      return ok({ ok: true, undo: this.tx(() => {
        for (const id of dests) copies[id] = { ...clone(src), enabled: copies[id]?.enabled ?? true }
        const key = `mcp:${name}`
        d.items[key] = { targets: [...new Set([...(d.items[key]?.targets ?? []), b.source, ...dests])], hash: mcpHash(src), autoSync: !!d.items[key]?.autoSync, mode: 'copy' }
      }) })
    }
    if ((m = p.match(/^\/api\/library\/mcps\/([^/]+)$/))) {
      const name = decodeURIComponent(m[1])
      const copies = d.mcps[name]
      if (!copies) return { status: 404, body: { error: `${name} not found` } }
      if (method === 'PUT') {
        const prev = copies[b.target]
        const next = this.fromInput(b.input, prev)
        const item = d.items[`mcp:${name}`]
        const synced = item ? this.resolve(item.targets).filter((id) => id !== b.target) : []
        return ok({ ok: true, synced, undo: this.tx(() => {
          copies[b.target] = next
          for (const id of synced) copies[id] = { ...clone(next), enabled: copies[id]?.enabled ?? true }
          if (item) item.hash = mcpHash(next)
        }) })
      }
      if (method === 'DELETE') {
        const ids = (params.get('targets') || '').split(',').filter(Boolean)
        return ok({ ok: true, undo: this.tx(() => {
          for (const id of ids) delete copies[id]
          const key = `mcp:${name}`
          if (d.items[key]) { const left = this.resolve(d.items[key].targets).filter((id) => !ids.includes(id)); if (left.length) d.items[key].targets = left; else delete d.items[key] }
          if (!Object.keys(copies).length) delete d.mcps[name]
        }) })
      }
    }
    if ((m = p.match(/^\/api\/library\/items\/(skill|mcp)\/([^/]+)$/))) {
      const [kind, name] = [m[1], decodeURIComponent(m[2])]
      const copies = kind === 'skill' ? d.skills[name] : d.mcps[name]
      if (!copies) return { status: 404, body: { error: `${name} not found` } }
      return ok({ ok: true, undo: this.tx(() => {
        const key = `${kind}:${name}`
        if (b.targets === null) { delete d.items[key]; return }
        const first = Object.values(copies)[0]
        const prev = d.items[key]
        d.items[key] = { targets: b.targets ?? prev?.targets ?? Object.keys(copies), hash: prev?.hash ?? (kind === 'skill' ? skillHash(first as Skill) : mcpHash(first as Server)), autoSync: b.autoSync ?? !!prev?.autoSync, mode: b.mode ?? prev?.mode ?? 'copy' }
      }) })
    }
    return { status: 404, body: { error: 'not found' } }
  }

  private createSkill(name: string, text: string, targets: string[], category: string | null, mode: 'copy' | 'symlink', extra: Record<string, string> = {}) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) throw Object.assign(new Error(`invalid skill name: "${name}" (letters, digits, - _ . only)`), { status: 400 })
    const pr = this.problems(text, name)
    if (pr.length) throw Object.assign(new Error(`SKILL.md: ${pr.join('; ')}`), { status: 400 })
    const ids = this.resolve(targets)
    if (!ids.length) throw Object.assign(new Error('no known target selected'), { status: 400 })
    const existing = ids.filter((id) => this.d.skills[name]?.[id])
    if (existing.length) throw Object.assign(new Error(`${name} exists already in ${existing.map((id) => this.target(id).label).join(', ')}`), { status: 409 })
    const undo = this.tx(() => {
      const s: Skill = { files: { ...extra, 'SKILL.md': text }, enabled: true, linked: false, category: category || null, mtimeMs: Date.now() }
      this.d.skills[name] ||= {}
      this.d.skills[name][ids[0]] = s
      this.copySkill(name, ids[0], ids.slice(1), mode)
      this.d.items[`skill:${name}`] = { targets, hash: skillHash(s), autoSync: false, mode }
    })
    return { ok: true, undo, name, targets: ids }
  }
}
