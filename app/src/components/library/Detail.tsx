// An item's details: what it is, one row per target (state, on/off switch, add or sync), the "always
// synced" target set, SKILL.md or the server config, the connection test and the danger zone.
import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { AlertTriangle, CircleCheck, CircleX, FileText, Link2, Pencil, Play, RefreshCw, Trash2 } from 'lucide-react-native'
import type { LibraryTarget, McpRow, McpTestResult, McpView, SkillDetail, SkillRow } from '@shared/library'
import { Text } from '@/components/ui/text'
import { Button, BUTTON_ICON } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Switch } from '@/components/ui/switch'
import { Markdown } from '@/components/Markdown'
import { errorText, remove, rowOf, setEnabled, setLibrary, setTargets, skillDetail, testMcp, useLibrary } from '@/lib/library'
import { NO_TARGETS } from '@/lib/library'
import { toast } from '@/lib/store'
import { isWebDesktop as D } from '@/lib/web-input'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { Chip, ItemTile, Panel, Section, StatusPill } from './parts'

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

export function Detail() {
  const open = useLibrary((s) => s.open)
  useLibrary((s) => s.inv) // re-render on every inventory change
  const row = rowOf(open)
  const targets = useLibrary((s) => s.inv?.targets ?? NO_TARGETS)
  if (!open) return null
  const close = () => setLibrary({ open: null })
  if (!row) return <Panel open side onClose={close} title={open.name}><Text className="text-sm text-muted-foreground">{t('Nicht mehr vorhanden.')}</Text></Panel>
  return (
    <Panel
      open
      side
      testID="library-detail"
      onClose={close}
      title={
        <View className="flex-row items-center gap-3">
          <ItemTile name={row.name} kind={row.kind} size={40} />
          <View className="min-w-0 flex-1">
            <Text className="text-base font-semibold tracking-tight" numberOfLines={1}>{row.name}</Text>
            <Text className="text-xs text-muted-foreground" numberOfLines={1}>
              {row.kind === 'skill' ? [t('Skill'), row.category].filter(Boolean).join(' · ') : `${t('MCP-Server')} · ${row.transport === 'stdio' ? 'stdio' : row.transport.toUpperCase()}`}
            </Text>
          </View>
        </View>
      }
    >
      {row.kind === 'skill' && !!row.description && <Text className={cn('text-foreground/90', D ? 'text-sm leading-6' : 'text-[15px] leading-6')}>{row.description}</Text>}
      {row.outOfSync && <DriftNotice row={row} targets={targets} />}
      <Targets row={row} targets={targets} />
      {row.kind === 'skill' ? <SkillFiles row={row} targets={targets} /> : <McpConfig row={row} targets={targets} />}
      <Danger row={row} targets={targets} />
    </Panel>
  )
}

function DriftNotice({ row, targets }: { row: SkillRow | McpRow; targets: LibraryTarget[] }) {
  const diff = targets.filter((tg) => row.status[tg.id] === 'different').map((tg) => tg.label)
  const missing = row.resolved.filter((id) => row.status[id] === 'missing').map((id) => targets.find((tg) => tg.id === id)?.label ?? id)
  return (
    <View className="gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3" testID="drift-notice">
      <View className="flex-row items-center gap-2">
        <Icon as={AlertTriangle} size={15} color="#d97706" />
        <Text className="flex-1 text-sm font-medium text-amber-800 dark:text-amber-200">{t('Nicht synchron')}</Text>
      </View>
      <Text className="text-[13px] text-amber-900/90 dark:text-amber-100/90">
        {[diff.length ? t('Andere Version in: {list}', { list: diff.join(', ') }) : '', missing.length ? t('Fehlt in: {list}', { list: missing.join(', ') }) : ''].filter(Boolean).join(' · ')}
      </Text>
      <View className="flex-row">
        <Button size="sm" variant="outline" testID="drift-sync" onPress={() => setLibrary({ dialog: { kind: 'sync', item: { kind: row.kind, name: row.name }, source: row.ref ?? undefined } })}>
          <Icon as={RefreshCw} size={14} /><Text>{t('Synchronisieren …')}</Text>
        </Button>
      </View>
    </View>
  )
}

function Targets({ row, targets }: { row: SkillRow | McpRow; targets: LibraryTarget[] }) {
  const item = { kind: row.kind, name: row.name }
  const present = Object.keys(row.copies)
  return (
    <Section title={t('Ziele')} testID="target-matrix">
      <View className="overflow-hidden rounded-lg border border-border">
        {targets.map((tg, i) => {
          const s = row.status[tg.id]
          const copy = row.copies[tg.id] as { linked?: boolean } | undefined
          return (
            <View key={tg.id} testID={`matrix-${tg.id}`} className={cn('flex-row items-center gap-3 px-3', D ? 'py-2.5' : 'py-3', i > 0 && 'border-t border-border', !tg.enabled && 'bg-muted/30')}>
              <View className="min-w-0 flex-1">
                <View className="flex-row items-center gap-1.5">
                  <Text className={cn('font-medium', D ? 'text-[13px]' : 'text-sm')} numberOfLines={1}>{tg.label}</Text>
                  {copy?.linked && <Icon as={Link2} size={12} tone="muted-foreground" />}
                  {!tg.enabled && <Text className="text-[11px] text-muted-foreground">{t('Provider aus')}</Text>}
                  {row.resolved.includes(tg.id) && <View className="h-1.5 w-1.5 rounded-full bg-primary/70" {...({ dataSet: { tip: t('Wird synchron gehalten') } } as object)} />}
                </View>
                <Text className="font-mono text-[11px] text-muted-foreground" numberOfLines={1}>{row.kind === 'skill' ? tg.skillsDir : tg.mcpFile}</Text>
              </View>
              <StatusPill status={s} />
              {s === 'missing' ? (
                <Button size="sm" variant="outline" disabled={!tg.writable} testID={`add-to-${tg.id}`}
                  onPress={() => setLibrary({ dialog: { kind: 'sync', item, source: row.ref ?? present[0], targets: [tg.id] } })}><Text>{t('Hinzufügen')}</Text></Button>
              ) : (
                <Switch value={s !== 'disabled'} disabled={!tg.writable} onValueChange={(v) => setEnabled(item, tg.id, v)} accessibilityLabel={`${tg.label} ${s !== 'disabled' ? t('ausschalten') : t('einschalten')}`} />
              )}
            </View>
          )
        })}
      </View>
      <View className="gap-3 rounded-lg border border-border p-3">
        <View className="flex-row items-center gap-3">
          <View className="flex-1 gap-0.5">
            <Text className={cn('font-medium', D ? 'text-[13px]' : 'text-sm')}>{t('Immer synchron halten')}</Text>
            <Text className="text-xs text-muted-foreground">
              {row.managed ? t('Änderungen hier gehen an: {list}', { list: row.resolved.map((id) => targets.find((tg) => tg.id === id)?.label ?? id).join(', ') }) : t('Merkt sich die Ziele; Bearbeitungen gehen an alle, Abweichungen werden markiert.')}
            </Text>
          </View>
          <Switch testID="managed-switch" value={row.managed} onValueChange={(v) => setTargets(item, v ? { targets: present } : { targets: null })} accessibilityLabel={t('Immer synchron halten')} />
        </View>
        {row.managed && (
          <>
            <View className="flex-row flex-wrap gap-1.5">
              {targets.map((tg) => {
                const on = (row.targetSet ?? []).includes(tg.id) || row.resolved.includes(tg.id)
                return <Chip key={tg.id} on={on} label={tg.label} onPress={() => setTargets(item, { targets: on ? (row.targetSet ?? []).filter((x) => x !== tg.id) : [...(row.targetSet ?? []), tg.id] })} />
              })}
            </View>
            <View className="flex-row items-center gap-3 border-t border-border pt-3">
              <View className="flex-1 gap-0.5">
                <Text className={cn('font-medium', D ? 'text-[13px]' : 'text-sm')}>{t('Änderungen von außen übernehmen')}</Text>
                <Text className="text-xs text-muted-foreground">{t('Ändert ein Agent eine Kopie, bekommen die anderen Ziele die Änderung automatisch. Aus: nur als Abweichung markiert.')}</Text>
              </View>
              <Switch value={row.autoSync} onValueChange={(v) => setTargets(item, { autoSync: v })} accessibilityLabel={t('Änderungen von außen übernehmen')} />
            </View>
          </>
        )}
      </View>
    </Section>
  )
}

function SkillFiles({ row, targets }: { row: SkillRow; targets: LibraryTarget[] }) {
  const present = targets.filter((tg) => row.copies[tg.id])
  const [target, setTarget] = useState(row.ref ?? present[0]?.id)
  const [detail, setDetail] = useState<SkillDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const copy = row.copies[target ?? '']
  useEffect(() => {
    if (!target || !row.copies[target]) return
    setError(null)
    skillDetail(row.name, target).then(setDetail, (e) => setError(errorText(e)))
  }, [row.name, target, copy?.hash])
  const body = detail?.skillMd?.replace(/^---\n[\s\S]*?\n---\n?/, '') ?? ''
  return (
    <Section
      title={t('Inhalt')}
      right={target && <Button size="sm" variant="outline" testID="edit-skill" onPress={() => setLibrary({ dialog: { kind: 'edit-skill', name: row.name, target } })}><Icon as={Pencil} size={13} /><Text>{t('Bearbeiten')}</Text></Button>}
    >
      {present.length > 1 && (
        <View className="flex-row flex-wrap gap-1.5">
          {present.map((tg) => <Chip key={tg.id} on={tg.id === target} label={`${tg.label}${row.status[tg.id] === 'different' ? ' ≠' : ''}`} onPress={() => setTarget(tg.id)} />)}
        </View>
      )}
      {copy?.linked && (
        <View className="flex-row items-center gap-2 rounded-md bg-muted/60 px-2.5 py-1.5">
          <Icon as={Link2} size={13} tone="muted-foreground" />
          <Text className="flex-1 text-xs text-muted-foreground" numberOfLines={1}>{t('Verlinkt: Änderungen landen in {path}', { path: copy.linkTarget ?? '' })}</Text>
        </View>
      )}
      {error ? <Text className="text-sm text-destructive">{error}</Text> : !detail ? <ActivityIndicator /> : (
        <>
          <View className="overflow-hidden rounded-lg border border-border">
            {detail.files.map((f, i) => (
              <View key={f.path} className={cn('flex-row items-center gap-2 px-3 py-2', i > 0 && 'border-t border-border')}>
                <Icon as={FileText} size={13} tone="muted-foreground" />
                <Text className="flex-1 font-mono text-xs" numberOfLines={1}>{f.path}</Text>
                <Text className="text-[11px] tabular-nums text-muted-foreground">{fmtSize(f.size)}</Text>
              </View>
            ))}
          </View>
          {!!body.trim() && <View className="rounded-lg border border-border bg-card px-4 py-1" testID="skill-preview"><Markdown text={body} /></View>}
        </>
      )}
    </Section>
  )
}

const KeyRows = ({ rows, label }: { rows: McpView['env']; label: string }) => !rows.length ? null : (
  <View className="gap-1">
    <Text className="text-xs text-muted-foreground">{label}</Text>
    {rows.map((r) => (
      <View key={r.key} className="flex-row items-center gap-2">
        <Text className="font-mono text-xs">{r.key}</Text>
        <Text className="font-mono text-xs text-muted-foreground">{r.ref ? `\${${r.ref}}` : r.set ? '••••••' : t('(leer)')}</Text>
      </View>
    ))}
  </View>
)

function McpConfig({ row, targets }: { row: McpRow; targets: LibraryTarget[] }) {
  const present = targets.filter((tg) => row.copies[tg.id])
  const [target, setTarget] = useState(row.ref ?? present[0]?.id)
  const [test, setTest] = useState<McpTestResult | 'running' | null>(null)
  const v = row.copies[target ?? ''] ?? Object.values(row.copies)[0]
  useEffect(() => setTest(null), [target])
  const run = async () => {
    setTest('running')
    try { setTest(await testMcp(row.name, target!)) } catch (e) { setTest({ ok: false, tools: [], error: errorText(e), ms: 0, via: 'handshake' }) }
  }
  return (
    <Section
      title={t('Konfiguration')}
      right={target && <Button size="sm" variant="outline" testID="edit-mcp" onPress={() => setLibrary({ dialog: { kind: 'edit-mcp', name: row.name, target } })}><Icon as={Pencil} size={13} /><Text>{t('Bearbeiten')}</Text></Button>}
    >
      {present.length > 1 && (
        <View className="flex-row flex-wrap gap-1.5">
          {present.map((tg) => <Chip key={tg.id} on={tg.id === target} label={`${tg.label}${row.status[tg.id] === 'different' ? ' ≠' : ''}`} onPress={() => setTarget(tg.id)} />)}
        </View>
      )}
      <View className="gap-3 rounded-lg border border-border bg-card p-3" testID="mcp-config">
        <Text selectable className="font-mono text-xs leading-5">{v.transport === 'stdio' ? [v.command, ...v.args].join(' ') : v.url}</Text>
        <KeyRows rows={v.env} label={t('Umgebung')} />
        <KeyRows rows={v.headers} label={t('Header')} />
        {(v.tools.include || v.tools.exclude) && (
          <Text className="text-xs text-muted-foreground">{v.tools.include ? t('Nur diese Tools: {list}', { list: v.tools.include.join(', ') }) : t('Ohne: {list}', { list: (v.tools.exclude ?? []).join(', ') })}</Text>
        )}
      </View>
      <Text className="text-xs text-muted-foreground">{t('Änderungen gelten für neue Chats und neu gestartete Agents.')}</Text>
      <View className="gap-2">
        <View className="flex-row items-center gap-2">
          <Button size="sm" variant="secondary" disabled={test === 'running' || !target} onPress={run} testID="test-mcp">
            {test === 'running' ? <ActivityIndicator size="small" /> : <Icon as={Play} size={13} />}<Text>{t('Verbindung testen')}</Text>
          </Button>
          <Text className="flex-1 text-[11px] text-muted-foreground">{v.transport === 'stdio' ? t('Startet den Server einmal mit seiner Konfiguration.') : t('Ruft den Server einmal auf.')}</Text>
        </View>
        {test && test !== 'running' && (
          <View className={cn('gap-1.5 rounded-lg border p-3', test.ok ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-destructive/40 bg-destructive/5')} testID="test-result">
            <View className="flex-row items-center gap-1.5">
              <Icon as={test.ok ? CircleCheck : CircleX} size={14} color={test.ok ? '#059669' : '#dc2626'} />
              <Text className="text-[13px] font-medium">{test.ok ? t('Verbunden: {n} Tools', { n: test.tools.length }) : t('Keine Verbindung')}</Text>
              <Text className="ml-auto text-[11px] tabular-nums text-muted-foreground">{test.ms} ms</Text>
            </View>
            {!!test.error && <Text className="font-mono text-xs text-destructive">{test.error}</Text>}
            {test.tools.slice(0, 40).map((tool) => (
              <View key={tool.name} className="flex-row gap-2">
                <Text className="font-mono text-xs">{tool.name}</Text>
                <Text className="flex-1 text-xs text-muted-foreground" numberOfLines={1}>{tool.description}</Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </Section>
  )
}

function Danger({ row, targets }: { row: SkillRow | McpRow; targets: LibraryTarget[] }) {
  const present = targets.filter((tg) => row.copies[tg.id])
  const [asking, setAsking] = useState(false)
  const [pick, setPick] = useState<string[]>(present.map((tg) => tg.id))
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    try {
      await remove({ kind: row.kind, name: row.name }, pick)
      if (pick.length === present.length) setLibrary({ open: null })
      setAsking(false)
    } catch (e) { toast(errorText(e), 'error') } finally { setBusy(false) }
  }
  return (
    <Section title={t('Gefahrenzone')}>
      {!asking ? (
        <View className="flex-row items-center gap-3 rounded-lg border border-destructive/30 p-3">
          <Text className="flex-1 text-[13px] text-muted-foreground">{row.kind === 'skill' ? t('Entfernt den Skill aus den gewählten Zielen (in den Papierkorb von Hermes UI).') : t('Entfernt den Server aus der Konfiguration der gewählten Ziele.')}</Text>
          <Button size="sm" variant="destructive" testID="delete" onPress={() => { setPick(present.map((tg) => tg.id)); setAsking(true) }}><Icon as={Trash2} size={13} tone="destructive" /><Text>{t('Entfernen …')}</Text></Button>
        </View>
      ) : (
        <View className="gap-3 rounded-lg border border-destructive/50 bg-destructive/5 p-3" testID="delete-confirm">
          <Text className="text-sm font-medium">{t('„{name}“ entfernen aus:', { name: row.name })}</Text>
          <View className="gap-1.5">
            {present.map((tg) => (
              <Pressable key={tg.id} onPress={() => setPick(pick.includes(tg.id) ? pick.filter((x) => x !== tg.id) : [...pick, tg.id])} className="flex-row items-center gap-2" accessibilityRole="checkbox" accessibilityState={{ checked: pick.includes(tg.id) }}>
                <View className={cn('h-4 w-4 items-center justify-center rounded border', pick.includes(tg.id) ? 'border-destructive bg-destructive' : 'border-input')}>{pick.includes(tg.id) && <Text className="text-[10px] font-bold text-white">✓</Text>}</View>
                <Text className="text-[13px]">{tg.label}</Text>
                <Text className="font-mono text-[11px] text-muted-foreground" numberOfLines={1}>{row.kind === 'skill' ? tg.skillsDir : tg.mcpFile}</Text>
              </Pressable>
            ))}
          </View>
          <Text className="text-xs text-muted-foreground">{t('Rückgängig ist kurz danach im Hinweis möglich.')}</Text>
          <View className="flex-row gap-2">
            <Button size="sm" variant="destructive" disabled={!pick.length || busy} onPress={go} testID="delete-confirm-button">
              <Icon as={Trash2} size={BUTTON_ICON - 3} tone="destructive" /><Text>{pick.length === 1 ? t('Aus 1 Ziel entfernen') : t('Aus {n} Zielen entfernen', { n: pick.length })}</Text>
            </Button>
            <Button size="sm" variant="ghost" onPress={() => setAsking(false)}><Text>{t('Abbrechen')}</Text></Button>
          </View>
        </View>
      )}
    </Section>
  )
}
