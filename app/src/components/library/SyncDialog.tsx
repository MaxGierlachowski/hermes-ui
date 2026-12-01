// Sync an item: pick the copy that wins (the source), the targets it goes to and, for skills, copy or
// link; the preview shows per target what happens and the diff before anything is written.
import { useEffect, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { ArrowRight } from 'lucide-react-native'
import type { SyncPlan } from '@shared/library'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Segmented } from '@/components/ui/segmented'
import { errorText, rowOf, sync, syncPlan, useLibrary, type Item } from '@/lib/library'
import { NO_TARGETS } from '@/lib/library'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { Chip, DiffView, Field, Panel, StatusPill, TargetPicker, useWide } from './parts'

const ACTION: Record<string, string> = { create: 'Neu', update: 'Aktualisieren', same: 'Schon gleich', skip: 'Übersprungen' }

export function SyncDialog({ item, source: initialSource, targets: initialTargets, onClose }: { item: Item; source?: string; targets?: string[]; onClose: () => void }) {
  useLibrary((s) => s.inv)
  const row = rowOf(item)
  const targets = useLibrary((s) => s.inv?.targets ?? NO_TARGETS)
  const wide = useWide()
  const present = targets.filter((tg) => row?.copies[tg.id])
  const [source, setSource] = useState(initialSource && row?.copies[initialSource] ? initialSource : row?.ref ?? present[0]?.id ?? '')
  // Default targets: where it is missing from its set or differs from the source.
  const [pick, setPick] = useState<string[]>(() => initialTargets ?? targets.filter((tg) => tg.id !== source && tg.writable && (row?.resolved.includes(tg.id) || row?.status[tg.id] === 'different') && row?.status[tg.id] !== 'same').map((tg) => tg.id))
  const [mode, setMode] = useState<'copy' | 'symlink'>(row?.mode ?? 'copy')
  const [plan, setPlan] = useState<SyncPlan | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dests = pick.filter((id) => id !== source)

  useEffect(() => {
    if (!source || !dests.length) { setPlan(null); return }
    let live = true
    setError(null)
    syncPlan(item, source, dests, item.kind === 'skill' ? mode : undefined).then((p) => live && setPlan(p), (e) => live && setError(errorText(e)))
    return () => { live = false }
  }, [source, dests.join(','), mode])

  const work = plan?.changes.filter((c) => c.action === 'create' || c.action === 'update') ?? []
  const go = async () => {
    setBusy(true)
    try { await sync(item, source, dests, item.kind === 'skill' ? mode : undefined); onClose() } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  if (!row) return null
  const label = (id: string) => targets.find((tg) => tg.id === id)?.label ?? id
  return (
    <Panel
      open
      onClose={onClose}
      width={wide ? 720 : undefined}
      testID="sync-dialog"
      title={t('„{name}“ synchronisieren', { name: item.name })}
      subtitle={t('Eine Kopie gewinnt; die gewählten Ziele bekommen genau diesen Stand. Überschriebenes kommt in den Papierkorb, Rückgängig geht.')}
      footer={
        <>
          {!!error && <Text className="mr-auto flex-1 text-xs text-destructive" numberOfLines={3}>{error}</Text>}
          <Button variant="ghost" onPress={onClose}><Text>{t('Abbrechen')}</Text></Button>
          <Button disabled={busy || !work.length} onPress={go} testID="sync-apply">{busy && <ActivityIndicator size="small" color="#fff" />}<Text>{work.length === 1 ? t('Auf 1 Ziel übertragen') : work.length ? t('Auf {n} Ziele übertragen', { n: work.length }) : t('Nichts zu tun')}</Text></Button>
        </>
      }
    >
      <Field label={t('Quelle')} hint={t('Die Kopie, deren Stand übernommen wird.')}>
        <View className="flex-row flex-wrap gap-1.5" testID="sync-source">
          {present.map((tg) => <Chip key={tg.id} testID={`source-${tg.id}`} on={tg.id === source} label={`${tg.label}${row.status[tg.id] === 'different' ? ' ≠' : ''}`} onPress={() => { setSource(tg.id); setPick((p) => p.filter((x) => x !== tg.id)) }} />)}
        </View>
      </Field>
      <Field label={t('Ziele')}><TargetPicker targets={targets} value={pick} onChange={setPick} exclude={[source]} /></Field>
      {item.kind === 'skill' && (
        <Field label={t('Art')} hint={mode === 'copy' ? t('Jedes Ziel bekommt eine eigene Kopie (Standard).') : t('Die Ziele zeigen per Symlink auf die Quelle: eine Datei, überall gleich.')}>
          <View className="flex-row"><Segmented value={mode} onChange={setMode} options={[{ id: 'copy', label: t('Kopie') }, { id: 'symlink', label: t('Link') }]} /></View>
        </Field>
      )}
      <View className="gap-3" testID="sync-preview">
        <Text className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t('Vorschau')}</Text>
        {!dests.length ? <Text className="text-sm text-muted-foreground">{t('Wähle mindestens ein Ziel.')}</Text> : !plan ? <ActivityIndicator /> : plan.changes.map((c) => (
          <View key={c.target} className="gap-2 rounded-lg border border-border p-3" testID={`plan-${c.target}`}>
            <View className="flex-row items-center gap-2">
              <Text className="text-[13px] text-muted-foreground" numberOfLines={1}>{label(source)}</Text>
              <Icon as={ArrowRight} size={13} tone="muted-foreground" />
              <Text className="flex-1 text-[13px] font-medium" numberOfLines={1}>{label(c.target)}</Text>
              {row.status[c.target] && <StatusPill status={row.status[c.target]} />}
              <View className={cn('rounded-full px-2 py-0.5', c.action === 'create' || c.action === 'update' ? 'bg-primary/10' : 'bg-muted')}>
                <Text className={cn('text-[11px] font-medium', c.action === 'create' || c.action === 'update' ? 'text-primary' : 'text-muted-foreground')}>{t(ACTION[c.action])}</Text>
              </View>
            </View>
            {!!c.note && <Text className="text-xs text-muted-foreground">{c.note}</Text>}
            {(c.notes ?? []).map((n) => <Text key={n} className="text-xs text-amber-700 dark:text-amber-300">{n}</Text>)}
            {c.linked && c.action === 'update' && <Text className="text-xs text-muted-foreground">{t('Verlinkte Kopie: der Ordner hinter dem Link wird aktualisiert.')}</Text>}
            {!!c.files?.length && <Text className="font-mono text-[11px] text-muted-foreground">{c.files.map((f) => `${f.change === 'added' ? '+' : f.change === 'removed' ? '−' : '~'} ${f.path}`).join('   ')}</Text>}
            {!!c.diff?.length && <DiffView lines={c.diff} />}
          </View>
        ))}
      </View>
    </Panel>
  )
}
