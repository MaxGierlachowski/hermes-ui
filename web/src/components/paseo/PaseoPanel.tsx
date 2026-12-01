import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, ChevronDown, ChevronRight, ExternalLink, Eye, Link2, Lock, Plus, Unlink, Wrench } from 'lucide-react'
import { toast } from 'sonner'
import { Markdown } from '@/components/ui/markdown'
import { Loader } from '@/components/ui/loader'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import { clock } from '@/lib/format'
import type { PaseoAgent, PaseoItem } from '@/lib/types'
import { AGENT_STATE, AgentStateDot, AgentIcon, agentBusy, agentKindLabel, agentMatchNote, agentStateLabel, agentTimelinePath, backgroundTaskText } from './AgentChip'
import { t } from '@/lib/i18n'
import { MediaImage } from '@/components/common/Media'

const REL_LABEL = { created: t('gestartet'), steers: t('gesteuert'), watches: t('beobachtet') } as const
const VIA_LABEL: Record<NonNullable<PaseoAgent['via']>, string | null> = { label: t('per Label verknüpft'), manual: t('von Hand angehängt'), successor: null, transcript: null }
type Candidate = { id: string; title: string | null; state: PaseoAgent['state']; account: string | null; cwd: string | null }

/**
 * "Paseo-Agents" tab of a session: list of linked agents, click opens a read-only transcript.
 * `open` is controlled by the thread so an inline agent card in the chat can open a transcript directly.
 */
export function PaseoPanel({ sessionId, version, open, onOpen, onBack, backLabel }: {
  sessionId: string
  version: string
  open: string | null
  onOpen: (agentId: string) => void
  onBack: () => void
  backLabel?: string
}) {
  const [agents, setAgents] = useState<PaseoAgent[] | null>(null)
  const [connected, setConnected] = useState(true)
  const [source, setSource] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await api<{ connected: boolean; source?: string | null; agents: PaseoAgent[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/paseo`)
      setAgents(r.agents)
      setConnected(r.connected)
      setSource(r.source ?? null)
    } catch { setAgents([]) }
  }, [sessionId])
  // `version` changes whenever the card's agent states change (pushed live), so the list follows.
  useEffect(() => { load() }, [load, version])
  const link = useCallback(async (agentId: string, attach: boolean) => {
    try {
      const r = await api<{ agents: PaseoAgent[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/agents${attach ? '' : `/${agentId}`}`, attach ? { method: 'POST', json: { agentId } } : { method: 'DELETE' })
      setAgents(r.agents)
    } catch (e) { toast.error(attach ? t('Agent konnte nicht angehängt werden') : t('Agent konnte nicht gelöst werden'), { description: e instanceof Error ? e.message : String(e) }) }
  }, [sessionId])

  if (open) return <Transcript agentId={open} onBack={onBack} backLabel={backLabel} />
  if (!agents) return <div className="flex justify-center py-8"><Loader variant="dots" /></div>

  const active = agents.filter((a) => !a.archived)
  const archived = agents.filter((a) => a.archived)
  return (
    <div className="flex flex-col gap-3 p-4">
      {!connected && agents.some((a) => a.provider !== 'hermes') && <p className="text-xs text-amber-600">{t('Paseo-Daemon nicht erreichbar – Status kann veraltet sein.')}</p>}
      {!agents.length && <p className="py-6 text-center text-sm text-muted-foreground">{t('Diese Session hat keine Agents gestartet oder gesteuert.')}</p>}
      {active.map((a) => <AgentRow key={a.id} a={a} onOpen={() => onOpen(a.id)} onDetach={() => link(a.id, false)} />)}
      {archived.length > 0 && (
        <Collapsible open={showArchived} onOpenChange={setShowArchived}>
          <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            {showArchived ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            {archived.length} archiviert
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 flex flex-col gap-2 opacity-60">
            {archived.map((a) => <AgentRow key={a.id} a={a} onOpen={() => onOpen(a.id)} onDetach={() => link(a.id, false)} />)}
          </CollapsibleContent>
        </Collapsible>
      )}
      {connected && <AttachAgent linked={agents} onPick={(id) => link(id, true)} />}
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Lock className="size-3" />{t('Nur lesen – Agents werden von Hermes gesteuert.')}{source && <span className="ml-auto font-mono opacity-70">{source}</span>}</p>
    </div>
  )
}

/** "Attach agent…": running and idle Paseo agents not linked yet, for agents started outside any chat. */
function AttachAgent({ linked, onPick }: { linked: PaseoAgent[]; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<Candidate[] | null>(null)
  useEffect(() => {
    if (!open) return
    api<{ agents: Candidate[] }>('/api/paseo/agents').then((r) => setList(r.agents)).catch(() => setList([]))
  }, [open])
  const have = new Set(linked.map((a) => a.id))
  const options = (list || []).filter((a) => !have.has(a.id))
  return (
    <Popover open={open} onOpenChange={(o) => { if (o) setList(null); setOpen(o) }}>
      <PopoverTrigger className="touch-hitbox inline-flex items-center gap-1.5 self-start text-xs text-muted-foreground hover:text-foreground touch:h-10 touch:text-[13px]"><Plus className="size-3.5" />{t('Agent anhängen…')}</PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-1">
        {!list && <div className="flex justify-center py-4"><Loader variant="dots" /></div>}
        {list && !options.length && <p className="px-2 py-3 text-center text-xs text-muted-foreground">{t('Keine laufenden oder wartenden Agents.')}</p>}
        <div className="flex max-h-72 flex-col overflow-auto">
          {options.map((a) => {
            const st = AGENT_STATE[a.state] || AGENT_STATE.unknown
            return (
              <button key={a.id} onClick={() => { setOpen(false); onPick(a.id) }} className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-muted touch:py-2.5">
                <span className="truncate text-sm">{a.title || a.id.slice(0, 8)}</span>
                <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  <span className={cn('inline-flex items-center gap-1', st.text)}><AgentStateDot state={a.state} />{agentStateLabel(a)}</span>
                  <span className="font-mono">{a.id.slice(0, 8)}</span>
                  {a.account && <span>{a.account}</span>}
                </span>
              </button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function AgentRow({ a, onOpen, onDetach }: { a: PaseoAgent; onOpen: () => void; onDetach: () => void }) {
  const st = AGENT_STATE[a.state] || AGENT_STATE.unknown
  const match = agentMatchNote(a.match)
  const via = a.via ? VIA_LABEL[a.via] : null
  return (
    <div className="group relative">
    {a.provider !== 'hermes' && (
      <button onClick={onDetach} title={t('Agent von dieser Karte lösen')} aria-label={t('Lösen')} className="touch-hitbox absolute right-8 top-2.5 z-10 inline-flex items-center rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100">
        <Unlink className="size-3.5" />
      </button>
    )}
    <button onClick={onOpen} className="flex w-full flex-col gap-1.5 rounded-lg border bg-card p-3 text-left transition-colors hover:border-foreground/20">
      <div className="flex items-start gap-2">
        <AgentIcon a={a} className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className={cn('min-w-0 flex-1 text-sm font-medium leading-snug', a.provider !== 'hermes' && 'pr-6')}>{a.title || a.id}</div>
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 touch:opacity-100" />
      </div>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-6 text-xs text-muted-foreground">
        <span className={cn('inline-flex items-center gap-1.5', st.text)}><AgentStateDot state={a.state} />{agentStateLabel(a)}</span>
        <span>{REL_LABEL[a.rel]}</span>
        {a.provider === 'hermes' ? <span>{agentKindLabel(a)}</span> : <>
          {a.account && <span>Account {a.account}</span>}
          {a.kind && <span>{a.kind}</span>}
        </>}
        {a.updatedAt && <span>{clock(Date.parse(a.updatedAt) / 1000)}</span>}
      </div>
      {a.pendingPermissions && a.pendingPermissions.length > 0 && (
        <div className="ml-6 rounded-md bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">
          Wartet auf Freigabe: {a.pendingPermissions.map((p) => p.title || p.name).join(', ')} – Hermes/Max entscheiden
        </div>
      )}
      {a.state === 'background' && backgroundTaskText(a) && <div className="ml-6 line-clamp-2 text-xs text-muted-foreground">{t('Im Hintergrund')}: {backgroundTaskText(a)}</div>}
      {a.lastError && <div className="ml-6 text-xs text-red-600 dark:text-red-400">{a.lastError}</div>}
      {a.goal && a.goal !== a.title && <div className="ml-6 line-clamp-2 text-xs text-muted-foreground/80">Ziel: {a.goal}</div>}
      {match && <div className="ml-6 text-[11px] italic text-muted-foreground">{match}</div>}
      {a.successorOf && <div className="ml-6 flex items-center gap-1 text-[11px] text-muted-foreground"><Link2 className="size-3" />{t('Nachfolger von {title}', { title: a.predecessorTitle || a.successorOf.slice(0, 8) })}</div>}
      {via && <div className="ml-6 text-[11px] italic text-muted-foreground">{via}</div>}
    </button>
    </div>
  )
}

function Transcript({ agentId, onBack, backLabel }: { agentId: string; onBack: () => void; backLabel?: string }) {
  const [data, setData] = useState<{ agent: PaseoAgent; items: PaseoItem[]; hasOlder: boolean } | null>(null)
  const [error, setError] = useState('')
  const [limit, setLimit] = useState(150)
  const load = useCallback(async () => {
    try {
      setData(await api(`${agentTimelinePath(agentId)}?limit=${limit}`))
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [agentId, limit])
  useEffect(() => { load() }, [load])
  // Live while the agent works: refetch the tail every 3 s.
  useEffect(() => {
    if (!agentBusy(data?.agent.state)) return
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [data?.agent.state, load])
  useEffect(() => { requestAnimationFrame(() => document.getElementById('paseo-end')?.scrollIntoView({ block: 'end' })) }, [data?.items.length])

  const a = data?.agent
  const st = a ? AGENT_STATE[a.state] || AGENT_STATE.unknown : null
  return (
    <div className="flex min-h-0 flex-col">
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur">
        <button onClick={onBack} className="touch-hitbox inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground touch:-ml-1 touch:h-10 touch:px-1 touch:text-[13px]"><ArrowLeft className="size-3.5" />{backLabel || t('Agents')}</button>
        <div className="min-w-0 flex-1 truncate text-sm font-medium">{a?.title || agentId}</div>
        {st && a && <span className={cn('inline-flex items-center gap-1.5 text-xs', st.text)}><AgentStateDot state={a.state} />{agentStateLabel(a)}</span>}
        {a?.deepLink && (
          <a href={a.deepLink} className="touch-hitbox inline-flex shrink-0 items-center gap-1 text-xs text-primary hover:underline touch:h-10 touch:px-1 touch:text-[13px]" title={t('In der Paseo-App öffnen')}>
            Paseo<ExternalLink className="size-3" />
          </a>
        )}
      </div>
      <div className="flex items-center gap-1.5 bg-muted/40 px-4 py-1.5 text-[11px] text-muted-foreground"><Eye className="size-3" />Read-only Transkript{agentBusy(a?.state) && t(' · aktualisiert live')}</div>
      <div className="flex flex-col gap-3 p-4">
        {error && <p className="text-sm text-destructive">{error}</p>}
        {!data && !error && <div className="flex justify-center py-8"><Loader variant="dots" /></div>}
        {data?.hasOlder && (
          <button className="touch-hitbox self-center text-xs text-muted-foreground hover:text-foreground touch:h-10 touch:px-3 touch:text-[13px]" onClick={() => setLimit((l) => Math.min(400, l + 150))}>{t('Ältere Einträge laden')}</button>
        )}
        {data?.items.map((it, i) => <Item key={`${it.ts}-${i}`} it={it} />)}
        <div id="paseo-end" />
      </div>
    </div>
  )
}

function Images({ urls }: { urls?: string[] }) {
  if (!urls?.length) return null
  return <div className="mt-2 flex flex-wrap gap-2">{urls.map((u) => <MediaImage key={u.slice(0, 120)} url={u} className="max-h-56" />)}</div>
}

function Item({ it }: { it: PaseoItem }) {
  const [open, setOpen] = useState(false)
  if (it.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-2xl rounded-br-md bg-muted px-3 py-2 text-sm ring-1 ring-border/60">
          <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{it.text}</div>
          <Images urls={it.images} />
          <div className="mt-1 text-right text-[10.5px] text-muted-foreground">{clock(it.ts)}</div>
        </div>
      </div>
    )
  }
  if (it.role === 'assistant') {
    return (
      <div>
        <Markdown className="prose prose-sm prose-zinc max-w-none break-words text-foreground dark:prose-invert prose-pre:bg-muted prose-pre:text-foreground prose-code:before:content-none prose-code:after:content-none">{it.text || ''}</Markdown>
        <Images urls={it.images} />
      </div>
    )
  }
  if (it.role === 'tool') {
    return (
      <div className="text-xs">
        <button onClick={() => setOpen((o) => !o)} className={cn('touch-hitbox inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/50 px-2 py-1 text-muted-foreground hover:text-foreground touch:py-1.5', it.status === 'failed' && 'border-red-500/40 text-red-600 dark:text-red-400')}>
          <Wrench className="size-3 shrink-0" />
          <span className="font-mono">{it.toolName}</span>
          {it.summary && <span className="truncate opacity-80">· {it.summary}</span>}
          <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
        </button>
        {open && it.text && <pre className="mt-1.5 max-h-72 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-muted/60 p-2 font-mono text-[11.5px] ring-1 ring-border">{it.text}</pre>}
        <Images urls={it.images} />
      </div>
    )
  }
  if (it.role === 'todo') {
    return (
      <div className="rounded-md border px-3 py-2 text-xs">
        {it.todos?.map((t, i) => <div key={i} className={cn('flex gap-1.5', t.done && 'text-muted-foreground line-through')}>{t.done ? '☑' : '☐'} {t.text}</div>)}
      </div>
    )
  }
  return <div className={cn('rounded-md px-3 py-1.5 text-xs', it.role === 'error' ? 'bg-red-500/10 text-red-600 dark:text-red-400' : 'bg-muted text-muted-foreground')}>{it.text}</div>
}
