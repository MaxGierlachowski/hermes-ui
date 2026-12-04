// An item's details: what it is, one row per target (state, on/off switch, add or sync), the "always
// synced" target set, SKILL.md or the server config, the connection test and the danger zone.
import { useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import { AlertTriangle, Check, CircleCheck, CircleX, FileText, Link2, Pencil, Play, RefreshCw, Trash2 } from 'lucide-react-native'
import type { LibraryTarget, McpRow, McpTestResult, McpView, SkillDetail, SkillRow } from '@shared/library'
import { Text } from '@/components/ui/text'
import { Button, BUTTON_ICON } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Switch } from '@/components/ui/switch'
import { Card } from '@/components/ui/card'
import { Notice } from '@/components/ui/notice'
import { Spinner } from '@/components/ui/spinner'
import { StatusDot } from '@/components/status'
import { Markdown } from '@/components/Markdown'
import { errorText, remove, rowOf, setEnabled, setLibrary, setTargets, skillDetail, testMcp, useLibrary } from '@/lib/library'
import { NO_TARGETS } from '@/lib/library'
import { toast } from '@/lib/store'
import { isWebDesktop as D } from '@/lib/web-input'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { Chip, Panel, Section, StatusPill, itemTone, useWide } from './parts'

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

export function Detail() {
  const open = useLibrary((s) => s.open)
  useLibrary((s) => s.inv) // re-render on every inventory change
  const row = rowOf(open)
  const targets = useLibrary((s) => s.inv?.targets ?? NO_TARGETS)
  const wide = useWide()
  if (!open) return null
  const close = () => setLibrary({ open: null })
  if (!row) return <Panel open side onClose={close} title={open.name}><Text className="text-sm text-muted-foreground">{t('Nicht mehr vorhanden.')}</Text></Panel>
  return (
    <Panel
      open
      side
      testID="library-detail"
      onClose={close}
      // The thread pane's header: status dot and title, the meta line under it.
      title={
        <View className="flex-row items-start gap-2">
          <StatusDot tone={itemTone(row)} className={wide ? 'mt-[6px]' : 'mt-[7px]'} />
          <Text className={cn('flex-1 font-semibold', wide ? 'text-touch leading-5' : 'text-base')} numberOfLines={wide ? 2 : 1} selectable>{row.name}</Text>
        </View>
      }
      subtitle={
        <Text className={cn('text-xs text-muted-foreground', wide ? 'pl-4' : 'pl-[18px]')} numberOfLines={1}>
          {row.kind === 'skill' ? [t('Skill'), row.category].filter(Boolean).join(' · ') : `${t('MCP-Server')} · ${row.transport === 'stdio' ? 'stdio' : row.transport.toUpperCase()}`}
        </Text>
      }
    >
      {row.kind === 'skill' && !!row.description && <Text className={cn('text-foreground/90', D ? 'text-dense leading-5' : 'text-touch leading-6')}>{row.description}</Text>}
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
    <Notice tone="warning" icon={AlertTriangle} title={t('Nicht synchron')} testID="drift-notice">
      <Text className={cn('text-foreground/90', D ? 'text-dense' : 'text-sm')}>
        {[diff.length ? t('Andere Version in: {list}', { list: diff.join(', ') }) : '', missing.length ? t('Fehlt in: {list}', { list: missing.join(', ') }) : ''].filter(Boolean).join(' · ')}
      </Text>
      <View className="flex-row">
        <Button size="sm" variant="outline" testID="drift-sync" onPress={() => setLibrary({ dialog: { kind: 'sync', item: { kind: row.kind, name: row.name }, source: row.ref ?? undefined } })}>
          <Icon as={RefreshCw} size={14} /><Text>{t('Synchronisieren …')}</Text>
        </Button>
      </View>
    </Notice>
  )
}

function Targets({ row, targets }: { row: SkillRow | McpRow; targets: LibraryTarget[] }) {
  const item = { kind: row.kind, name: row.name }
  const present = Object.keys(row.copies)
  return (
    <Section title={t('Ziele')} testID="target-matrix">
      <Card className="overflow-hidden">
        {targets.map((tg, i) => {
          const s = row.status[tg.id]
          const copy = row.copies[tg.id] as { linked?: boolean } | undefined
          return (
            <View key={tg.id} testID={`matrix-${tg.id}`} className={cn('flex-row items-center gap-3 px-3', D ? 'py-2.5' : 'py-3', i > 0 && 'border-t border-border', !tg.enabled && 'bg-muted/40')}>
              <View className="min-w-0 flex-1">
                <View className="flex-row items-center gap-1.5">
                  <Text className={cn('font-medium', D ? 'text-dense' : 'text-sm')} numberOfLines={1}>{tg.label}</Text>
                  {copy?.linked && <Icon as={Link2} size={12} tone="muted-foreground" />}
                  {!tg.enabled && <Text className="text-meta text-muted-foreground">{t('Provider aus')}</Text>}
                  {row.resolved.includes(tg.id) && <View className="h-1.5 w-1.5 rounded-full bg-primary/70" {...({ dataSet: { tip: t('Wird synchron gehalten') } } as object)} />}
                </View>
                <Text className="font-mono text-meta text-muted-foreground" numberOfLines={1}>{row.kind === 'skill' ? tg.skillsDir : tg.mcpFile}</Text>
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
      </Card>
      <Card className="gap-3 p-3">
        <View className="flex-row items-center gap-3">
          <View className="flex-1 gap-0.5">
            <Text className={cn('font-medium', D ? 'text-dense' : 'text-sm')}>{t('Immer synchron halten')}</Text>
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
                <Text className={cn('font-medium', D ? 'text-dense' : 'text-sm')}>{t('Änderungen von außen übernehmen')}</Text>
                <Text className="text-xs text-muted-foreground">{t('Ändert ein Agent eine Kopie, bekommen die anderen Ziele die Änderung automatisch. Aus: nur als Abweichung markiert.')}</Text>
              </View>
              <Switch value={row.autoSync} onValueChange={(v) => setTargets(item, { autoSync: v })} accessibilityLabel={t('Änderungen von außen übernehmen')} />
            </View>
          </>
        )}
      </Card>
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
        <View className="flex-row items-center gap-2 rounded-lg bg-muted/60 px-2.5 py-1.5 dark:bg-accent/60">
          <Icon as={Link2} size={13} tone="muted-foreground" />
          <Text className="flex-1 text-xs text-muted-foreground" numberOfLines={1}>{t('Verlinkt: Änderungen landen in {path}', { path: copy.linkTarget ?? '' })}</Text>
        </View>
      )}
      {error ? <Text className="text-sm text-destructive">{error}</Text> : !detail ? <Spinner /> : (
        <>
          <Card className="overflow-hidden">
            {detail.files.map((f, i) => (
              <View key={f.path} className={cn('flex-row items-center gap-2 px-3 py-2', i > 0 && 'border-t border-border')}>
                <Icon as={FileText} size={13} tone="muted-foreground" />
                <Text className="flex-1 font-mono text-xs" numberOfLines={1}>{f.path}</Text>
                <Text className="text-meta tabular-nums text-muted-foreground">{fmtSize(f.size)}</Text>
              </View>
            ))}
          </Card>
          {/* A report's box in the inbox: Markdown on the canvas colour with a hairline. */}
          {!!body.trim() && <View className="hk-thread rounded-lg border border-border/70 bg-background px-3 py-1" testID="skill-preview"><Markdown text={body} /></View>}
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
      <Card className="gap-3 p-3" testID="mcp-config">
        <Text selectable className="font-mono text-xs leading-5">{v.transport === 'stdio' ? [v.command, ...v.args].join(' ') : v.url}</Text>
        <KeyRows rows={v.env} label={t('Umgebung')} />
        <KeyRows rows={v.headers} label={t('Header')} />
        {(v.tools.include || v.tools.exclude) && (
          <Text className="text-xs text-muted-foreground">{v.tools.include ? t('Nur diese Tools: {list}', { list: v.tools.include.join(', ') }) : t('Ohne: {list}', { list: (v.tools.exclude ?? []).join(', ') })}</Text>
        )}
      </Card>
      <Text className="text-xs text-muted-foreground">{t('Änderungen gelten für neue Chats und neu gestartete Agents.')}</Text>
      <View className="gap-2">
        <View className="flex-row items-center gap-2">
          <Button size="sm" variant="secondary" disabled={test === 'running' || !target} onPress={run} testID="test-mcp">
            {test === 'running' ? <Spinner /> : <Icon as={Play} size={13} />}<Text>{t('Verbindung testen')}</Text>
          </Button>
          <Text className="flex-1 text-xs text-muted-foreground">{v.transport === 'stdio' ? t('Startet den Server einmal mit seiner Konfiguration.') : t('Ruft den Server einmal auf.')}</Text>
        </View>
        {test && test !== 'running' && (
          <Notice tone={test.ok ? 'success' : 'danger'} icon={test.ok ? CircleCheck : CircleX} testID="test-result"
            title={test.ok ? t('Verbunden: {n} Tools', { n: test.tools.length }) : t('Keine Verbindung')}
            right={<Text className="pt-0.5 text-meta tabular-nums text-muted-foreground">{test.ms} ms</Text>}>
            {!!test.error && <Text className="font-mono text-xs text-destructive">{test.error}</Text>}
            {test.tools.length > 0 && (
              <View className="gap-1">
                {test.tools.slice(0, 40).map((tool) => (
                  <View key={tool.name} className="flex-row gap-2">
                    <Text className="font-mono text-xs">{tool.name}</Text>
                    <Text className="flex-1 text-xs text-muted-foreground" numberOfLines={1}>{tool.description}</Text>
                  </View>
                ))}
              </View>
            )}
          </Notice>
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
        <Card className="flex-row items-center gap-3 p-3">
          <Text className={cn('flex-1 text-muted-foreground', D ? 'text-xs' : 'text-sm')}>{row.kind === 'skill' ? t('Entfernt den Skill aus den gewählten Zielen (in den Papierkorb von Hermes UI).') : t('Entfernt den Server aus der Konfiguration der gewählten Ziele.')}</Text>
          <Button size="sm" variant="destructive" testID="delete" onPress={() => { setPick(present.map((tg) => tg.id)); setAsking(true) }}><Icon as={Trash2} size={13} tone="destructive" /><Text>{t('Entfernen …')}</Text></Button>
        </Card>
      ) : (
        <Card className="gap-3 border-destructive/40 p-3" testID="delete-confirm">
          <Text className={cn('font-medium', D ? 'text-dense' : 'text-sm')}>{t('„{name}“ entfernen aus:', { name: row.name })}</Text>
          <View className="gap-1.5">
            {present.map((tg) => (
              <Pressable key={tg.id} onPress={() => setPick(pick.includes(tg.id) ? pick.filter((x) => x !== tg.id) : [...pick, tg.id])} className="flex-row items-center gap-2" accessibilityRole="checkbox" accessibilityState={{ checked: pick.includes(tg.id) }}>
                <View className={cn('h-4 w-4 items-center justify-center rounded-sm border', pick.includes(tg.id) ? 'border-destructive bg-destructive' : 'border-input dark:bg-input/30')}>{pick.includes(tg.id) && <Icon as={Check} size={12} strokeWidth={3} tone="primary-foreground" />}</View>
                <Text className={D ? 'text-dense' : 'text-sm'}>{tg.label}</Text>
                <Text className="shrink font-mono text-meta text-muted-foreground" numberOfLines={1}>{row.kind === 'skill' ? tg.skillsDir : tg.mcpFile}</Text>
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
        </Card>
      )}
    </Section>
  )
}
