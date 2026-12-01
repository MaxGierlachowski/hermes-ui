// The Skills & MCPs tab: every skill and MCP server of Hermes (all profiles) and of the agents Paseo
// starts (each Claude Code config dir, Codex), one card per item with the targets it is on and whether
// its copies agree. Like Claude's settings for skills and connectors: a segmented control, search,
// filter chips, a card grid (a list on phones), a detail sheet and dialogs to add, edit and sync.
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import { Pressable, ScrollView, TextInput, View } from 'react-native'
import { AlertTriangle, ChevronRight, Download, FilePlus2, Globe, Plug, Plus, RefreshCw, Search, SearchX, SquareTerminal, X } from 'lucide-react-native'
import type { LibraryTarget, McpRow, SkillRow } from '@shared/library'
import { matchesQuery } from '@shared/library'
import { Text } from '@/components/ui/text'
import { Button, BUTTON_ICON } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { Kbd } from '@/components/ui/kbd'
import { Switch } from '@/components/ui/switch'
import { Segmented } from '@/components/ui/segmented'
import { Sheet } from '@/components/Sheet'
import { getLibrary, loadLibrary, setEnabledAll, setLibrary, useLibrary, type Dialog } from '@/lib/library'
import { openMenu } from '@/lib/menu'
import { isWebDesktop as D } from '@/lib/web-input'
import { shadow } from '@/lib/shadow'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { Chip, ItemTile, SkeletonCard, TargetBadges, useWide } from './parts'
import { Detail } from './Detail'
import { SkillEditor } from './SkillEditor'
import { McpForm } from './McpForm'
import { SyncDialog } from './SyncDialog'
import { ImportDialog } from './ImportDialog'

type Row = SkillRow | McpRow

// `/` on the desktop focuses the search of this tab (DesktopHome calls it).
let searchRef: ComponentRef<typeof TextInput> | null = null
export const focusLibrarySearch = () => searchRef?.focus()

const isOn = (r: Row) => Object.values(r.status).some((s) => s === 'same' || s === 'different')
const presentIn = (r: Row) => Object.entries(r.status).filter(([, s]) => s !== 'missing').map(([id]) => id)

function Card({ row, targets, grid }: { row: Row; targets: LibraryTarget[]; grid: boolean }) {
  const on = isOn(row)
  const meta = row.kind === 'skill' ? row.category : row.transport === 'stdio' ? 'stdio' : row.transport.toUpperCase()
  const linked = row.kind === 'skill' && Object.values(row.copies).some((c) => c.linked)
  return (
    <Pressable
      testID="library-card"
      accessibilityRole="button"
      accessibilityLabel={row.name}
      onPress={() => setLibrary({ open: { kind: row.kind, name: row.name } })}
      className={cn('gap-3 bg-card web:transition-shadow', grid ? 'h-full rounded-xl border border-border/80 p-4 web:hover:border-border' : 'border-b border-border/70 px-4 py-3.5 active:bg-muted/50')}
      style={grid ? shadow('sm') : undefined}
    >
      <View className="flex-row items-start gap-3">
        <ItemTile name={row.name} kind={row.kind} size={grid ? 36 : 40} />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <Text className={cn('shrink font-medium', D ? 'text-sm' : 'text-[15px]')} numberOfLines={1}>{row.name}</Text>
            {row.outOfSync && <View testID="drift-dot" className="h-2 w-2 rounded-full bg-amber-500" accessibilityLabel={t('Nicht synchron')} {...({ dataSet: { tip: t('Nicht synchron') } } as object)} />}
          </View>
          <Text className={cn('text-muted-foreground', D ? 'text-xs leading-[18px]' : 'text-[13px] leading-[18px]')} numberOfLines={grid ? 2 : 1}>
            {row.kind === 'skill' ? row.description || t('Keine Beschreibung') : row.summary}
          </Text>
        </View>
        {/* One switch for all its targets; per target in the details. */}
        <View onStartShouldSetResponder={() => true} className="pt-0.5">
          <Switch value={on} onValueChange={(v) => setEnabledAll({ kind: row.kind, name: row.name }, presentIn(row), v)} accessibilityLabel={`${row.name} ${on ? t('ausschalten') : t('einschalten')}`} />
        </View>
      </View>
      <View className={cn('flex-row items-center gap-2', grid && 'mt-auto')}>
        <View className="min-w-0 flex-1"><TargetBadges targets={targets} status={row.status} max={grid ? 4 : 3} /></View>
        {row.kind === 'mcp' && <Icon as={row.transport === 'stdio' ? SquareTerminal : Globe} size={13} tone="muted-foreground" />}
        {!!meta && row.kind === 'skill' && <Text className="text-[11px] text-muted-foreground" numberOfLines={1}>{meta}</Text>}
        {linked && <Text className="text-[11px] text-muted-foreground">· {t('verlinkt')}</Text>}
        {!grid && <Icon as={ChevronRight} size={16} tone="muted-foreground" />}
      </View>
    </Pressable>
  )
}

function Empty({ icon, title, text, action }: { icon: typeof Plug; title: string; text: string; action?: { label: string; onPress: () => void } }) {
  return (
    <View className="items-center gap-3 px-6 py-16" testID="library-empty">
      <View className="h-12 w-12 items-center justify-center rounded-2xl bg-muted"><Icon as={icon} size={22} tone="muted-foreground" /></View>
      <Text className="text-base font-medium">{title}</Text>
      <Text className="max-w-md text-center text-sm text-muted-foreground">{text}</Text>
      {action && <Button variant="outline" onPress={action.onPress}><Text>{action.label}</Text></Button>}
    </View>
  )
}

const ADD: { id: Dialog['kind']; label: string; icon: typeof Plug; skills?: boolean }[] = [
  { id: 'new-skill', label: 'Neuer Skill', icon: FilePlus2 },
  { id: 'import-skill', label: 'Skill importieren', icon: Download },
  { id: 'add-mcp', label: 'MCP-Server hinzufügen', icon: Plug },
]
const openDialog = (id: Dialog['kind']) => setLibrary({ dialog: { kind: id } as Dialog })

export function Library() {
  const inv = useLibrary((s) => s.inv)
  const loading = useLibrary((s) => s.loading)
  const error = useLibrary((s) => s.error)
  const segment = useLibrary((s) => s.segment)
  const q = useLibrary((s) => s.q)
  const target = useLibrary((s) => s.target)
  const drift = useLibrary((s) => s.drift)
  const enabled = useLibrary((s) => s.enabled)
  const wide = useWide()
  const [width, setWidth] = useState(0)
  const [addSheet, setAddSheet] = useState(false)
  const addRef = useRef<ComponentRef<typeof View>>(null)
  const search = useRef<ComponentRef<typeof TextInput>>(null)
  useEffect(() => { searchRef = search.current; return () => { searchRef = null } })
  useEffect(() => { if (!getLibrary().inv) loadLibrary() }, [])

  const all: Row[] = inv ? (segment === 'skills' ? inv.skills : inv.mcps) : []
  const rows = useMemo(() => all.filter((r) => matchesQuery(r, q)
    && (!target || (r.status[target] && r.status[target] !== 'missing'))
    && (!drift || r.outOfSync)
    && (enabled === 'all' || (enabled === 'on') === isOn(r))), [all, q, target, drift, enabled])
  const driftCount = all.filter((r) => r.outOfSync).length
  const targets = inv?.targets ?? []
  const filtered = !!(q || target || drift || enabled !== 'all')
  const cols = !wide ? 1 : width >= 1180 ? 3 : width >= 760 ? 2 : 1

  const add = () => {
    if (!wide) { setAddSheet(true); return }
    addRef.current?.measure?.((_x: number, _y: number, w: number, h: number, px: number, py: number) => {
      openMenu(ADD.map((a) => ({ id: a.id, text: t(a.label) })), { x: px + w, y: py + h + 4, align: 'right' }, (id) => openDialog(id as Dialog['kind']))
    })
  }

  const header = (
    <View className={cn('gap-4', wide ? 'px-6 pt-6' : 'px-4 pt-3')}>
      {wide && (
        <View className="flex-row items-start gap-3">
          <View className="min-w-0 flex-1 gap-1">
            <Text className="text-xl font-semibold tracking-tight">{t('Skills & MCPs')}</Text>
            <Text className="text-sm text-muted-foreground">{t('Skills und MCP-Server für Hermes und die Agents, die Paseo startet: an einem Ort, synchron über alle Profile und Konten.')}</Text>
          </View>
          <Button variant="ghost" size="icon-sm" onPress={() => loadLibrary()} accessibilityLabel={t('Neu laden')} {...({ dataSet: { tip: t('Neu laden') } } as object)}><Icon as={RefreshCw} size={15} /></Button>
          <View ref={addRef} collapsable={false}>
            <Button onPress={add} testID="library-add"><Icon as={Plus} size={BUTTON_ICON} tone="primary-foreground" /><Text>{t('Hinzufügen')}</Text></Button>
          </View>
        </View>
      )}
      <View className={cn('gap-2.5', wide && 'flex-row items-center')}>
        <Segmented
          value={segment}
          grow={!wide}
          onChange={(v) => setLibrary({ segment: v })}
          options={[
            { id: 'skills', label: `${t('Skills')}${inv ? `  ${inv.skills.length}` : ''}`, testID: 'segment-skills' },
            { id: 'mcps', label: `${t('MCP-Server')}${inv ? `  ${inv.mcps.length}` : ''}`, testID: 'segment-mcps' },
          ]}
        />
        <View className={cn('flex-row items-center', wide ? 'w-72' : '')}>
          <Icon as={Search} size={15} tone="muted-foreground" style={{ position: 'absolute', left: 10, zIndex: 1 }} />
          <Input
            ref={search}
            testID="library-search"
            value={q}
            onChangeText={(v) => setLibrary({ q: v })}
            placeholder={segment === 'skills' ? t('Skills suchen …') : t('MCP-Server suchen …')}
            className={cn('flex-1 pl-8', q ? 'pr-8' : wide ? 'pr-9' : '')}
            autoCorrect={false}
            autoCapitalize="none"
          />
          {q ? (
            <Pressable onPress={() => setLibrary({ q: '' })} hitSlop={8} className="absolute right-2" accessibilityLabel={t('Suche leeren')}><Icon as={X} size={14} tone="muted-foreground" /></Pressable>
          ) : wide ? <Kbd className="absolute right-2">/</Kbd> : null}
        </View>
        {wide && <View className="flex-1" />}
        {wide && (
          <Segmented value={enabled} onChange={(v) => setLibrary({ enabled: v })} options={[{ id: 'all', label: t('Alle') }, { id: 'on', label: t('Ein') }, { id: 'off', label: t('Aus') }]} />
        )}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-1.5 pr-4" keyboardShouldPersistTaps="handled">
        {driftCount > 0 && <Chip testID="filter-drift" on={drift} tone="warning" label={t('Nicht synchron')} count={driftCount} onPress={() => setLibrary({ drift: !drift })} />}
        <Chip on={!target} label={t('Alle Ziele')} onPress={() => setLibrary({ target: null })} />
        {targets.map((tg) => (
          <Chip key={tg.id} testID={`filter-target-${tg.id}`} on={target === tg.id} label={`${tg.label}${tg.enabled ? '' : ` (${t('aus')})`}`}
            count={all.filter((r) => r.status[tg.id] && r.status[tg.id] !== 'missing').length}
            onPress={() => setLibrary({ target: target === tg.id ? null : tg.id })} />
        ))}
      </ScrollView>
      {!!targets.find((tg) => tg.error) && (
        <View className="flex-row items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <Icon as={AlertTriangle} size={14} color="#d97706" />
          <Text className="flex-1 text-xs text-amber-800 dark:text-amber-200">{targets.filter((tg) => tg.error).map((tg) => `${tg.label}: ${tg.error}`).join(' · ')}</Text>
        </View>
      )}
    </View>
  )

  let body
  if (!inv && (loading || !error)) {
    body = <View className={cn(wide ? 'flex-row flex-wrap px-5' : '')}>{[0, 1, 2, 3, 4, 5].map((i) => <View key={i} className={wide ? 'p-1.5' : ''} style={wide ? { width: `${100 / Math.max(cols, 1)}%` } : undefined}><SkeletonCard row={!wide} /></View>)}</View>
  } else if (!inv) {
    body = <Empty icon={AlertTriangle} title={t('Bibliothek nicht erreichbar')} text={error || ''} action={{ label: t('Erneut versuchen'), onPress: () => loadLibrary() }} />
  } else if (!targets.length) {
    body = <Empty icon={Plug} title={t('Keine Ziele gefunden')} text={t('Hermes UI sucht in ~/.hermes (mit Profilen), ~/.claude, den Claude-Konten aus Paseos Providern und ~/.codex. Weitere Ziele: HERMES_UI_LIBRARY_TARGETS.')} />
  } else if (!rows.length) {
    body = filtered
      ? <Empty icon={SearchX} title={t('Nichts gefunden')} text={t('Kein Eintrag passt zu Suche und Filtern.')} action={{ label: t('Filter zurücksetzen'), onPress: () => setLibrary({ q: '', target: null, drift: false, enabled: 'all' }) }} />
      : segment === 'skills'
        ? <Empty icon={FilePlus2} title={t('Noch keine Skills')} text={t('Lege einen Skill an oder importiere einen; er landet in den Zielen, die du wählst.')} action={{ label: t('Neuer Skill'), onPress: () => openDialog('new-skill') }} />
        : <Empty icon={Plug} title={t('Noch keine MCP-Server')} text={t('Füge einen Server hinzu, per Formular oder als JSON aus einer README.')} action={{ label: t('MCP-Server hinzufügen'), onPress: () => openDialog('add-mcp') }} />
  } else if (wide) {
    body = (
      <View className="flex-row flex-wrap px-[18px]">
        {rows.map((r) => <View key={r.name} className="p-1.5" style={{ width: `${100 / cols}%` }}><Card row={r} targets={targets} grid /></View>)}
      </View>
    )
  } else {
    body = <View className="border-t border-border/70">{rows.map((r) => <Card key={r.name} row={r} targets={targets} grid={false} />)}</View>
  }

  return (
    <View className="flex-1" onLayout={(e) => setWidth(e.nativeEvent.layout.width)} testID="library">
      <ScrollView className="flex-1" contentContainerClassName={cn('mx-auto w-full max-w-[1240px] gap-4', wide ? 'pb-10' : 'pb-28')} keyboardShouldPersistTaps="handled">
        {header}
        {body}
      </ScrollView>
      {!wide && (
        <Button size="lg" className="absolute bottom-4 right-4 rounded-full" style={shadow('lg')} onPress={() => setAddSheet(true)} testID="library-add" accessibilityLabel={t('Hinzufügen')}>
          <Icon as={Plus} tone="primary-foreground" /><Text>{t('Hinzufügen')}</Text>
        </Button>
      )}
      <Sheet open={addSheet} onClose={() => setAddSheet(false)}>
        <View className="gap-1 pb-2">
          {ADD.map((a) => (
            // The dialog opens once the sheet is gone: two modals at once fight over the focus (react-native-web's focus trap).
            <Pressable key={a.id} onPress={() => { setAddSheet(false); setTimeout(() => openDialog(a.id), 240) }} className="h-14 flex-row items-center gap-3 rounded-lg px-2 active:bg-muted" accessibilityRole="button">
              <Icon as={a.icon} size={20} /><Text className="text-[15px]">{t(a.label)}</Text>
            </Pressable>
          ))}
        </View>
      </Sheet>
      <Detail />
      <Dialogs />
    </View>
  )
}

function Dialogs() {
  const dialog = useLibrary((s) => s.dialog)
  const close = () => setLibrary({ dialog: null })
  if (!dialog) return null
  if (dialog.kind === 'new-skill') return <SkillEditor onClose={close} />
  if (dialog.kind === 'edit-skill') return <SkillEditor name={dialog.name} target={dialog.target} onClose={close} />
  if (dialog.kind === 'import-skill') return <ImportDialog onClose={close} />
  if (dialog.kind === 'add-mcp') return <McpForm onClose={close} />
  if (dialog.kind === 'edit-mcp') return <McpForm name={dialog.name} target={dialog.target} onClose={close} />
  return <SyncDialog item={dialog.item} source={dialog.source} targets={dialog.targets} onClose={close} />
}
