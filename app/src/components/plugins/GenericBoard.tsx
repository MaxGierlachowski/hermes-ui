// A plugin's board view as columns of cards. Phone: one column per page (the board's pager) under a
// scrollable row of column pills; tablet and desktop: columns side by side, scrolling sideways when they do
// not fit. Moving a card: drag it onto another column or use the right-click menu (desktop), long-press for
// a sheet (touch); only the moves the view allows are offered.
import { memo, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import { Animated, FlatList, Pressable, ScrollView, View, useWindowDimensions, type ScrollViewInstance } from 'react-native'
import { Check } from 'lucide-react-native'
import type { BoardColumnDef, BoardView, CardDef } from '@shared/plugins'
import { Text } from '@/components/ui/text'
import { Icon } from '@/components/ui/icon'
import { Pager, type PagerHandle } from '@/components/Pager'
import { Sheet } from '@/components/Sheet'
import { PluginCard, TONE_DOT, tone } from './PluginCard'
import { ColumnTabs } from '@/components/board/ColumnTabs'
import { moveTargets } from '@/lib/plugins'
import { useCardDrag, useColumnDrop, isWebDesktop as D } from '@/lib/web-input'
import { openMenu } from '@/lib/menu'
import { haptic } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import type { Layout } from '@/lib/nav'

type Props = {
  plugin: string
  view: BoardView
  layout: Layout
  openItem: string | null
  onOpen: (id: string) => void
  onMove: (id: string, to: string) => void
}

const byColumn = (view: BoardView) => {
  const lists: Record<string, CardDef[]> = Object.fromEntries(view.columns.map((c) => [c.id, [] as CardDef[]]))
  for (const c of view.cards) (lists[c.column] ||= []).push(c)
  for (const k of Object.keys(lists)) lists[k].sort((a, b) => (b.time || 0) - (a.time || 0))
  return lists
}

function menuFor(view: BoardView, card: CardDef, at: { x: number; y: number }, onOpen: (id: string) => void, onMove: (id: string, to: string) => void) {
  const targets = moveTargets(view, card.column)
  openMenu([
    { id: 'open', text: t('Öffnen') },
    ...(targets.length ? ['-' as const, ...targets.map((c) => ({ id: `col:${c.id}`, text: `${t('Verschieben nach')} ${c.label}` }))] : []),
  ], at, (id) => {
    if (id === 'open') onOpen(card.id)
    else if (id.startsWith('col:')) onMove(card.id, id.slice(4))
  })
}

/** Touch: where a long-pressed card can go. */
function MoveSheet({ view, card, onClose, onMove }: { view: BoardView; card: CardDef | null; onClose: () => void; onMove: (id: string, to: string) => void }) {
  const targets = card ? moveTargets(view, card.column) : []
  return (
    <Sheet open={!!card} onClose={onClose}>
      <Text className="mb-1 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('Verschieben nach')}</Text>
      {targets.length === 0 && <Text className="px-1 py-3 text-sm text-muted-foreground">{t('Diese Karte lässt sich nicht verschieben.')}</Text>}
      {targets.map((c) => (
        <Pressable key={c.id} onPress={() => { haptic('select'); onClose(); if (card) onMove(card.id, c.id) }} className="min-h-12 flex-row items-center gap-3 rounded-lg px-2 active:bg-accent">
          <View className={cn('h-2.5 w-2.5 rounded-full', TONE_DOT[tone(c.tone)])} />
          <Text className="flex-1 text-[15px]">{c.label}</Text>
        </Pressable>
      ))}
      {card && (
        <Pressable onPress={onClose} className="min-h-12 flex-row items-center gap-3 rounded-lg px-2 active:bg-accent">
          <Icon as={Check} size={14} tone="muted-foreground" />
          <Text className="flex-1 text-[15px] text-muted-foreground">{view.columns.find((c) => c.id === card.column)?.label}</Text>
        </Pressable>
      )}
    </Sheet>
  )
}

const DragCard = memo(function DragCard({ card, plugin, view, dot, open, onOpen, onMove, onLongPress }: { card: CardDef; plugin: string; view: BoardView; dot: BoardColumnDef['tone']; open: boolean; onOpen: (id: string) => void; onMove: (id: string, to: string) => void; onLongPress: (c: CardDef) => void }) {
  const ref = useRef<ComponentRef<typeof View>>(null)
  useCardDrag(ref, card.id, (at) => menuFor(view, card, at, onOpen, onMove), `application/x-hermes-plugin-${plugin}`)
  return (
    <View ref={ref} {...({ dataSet: { hkCard: open ? 'open' : '' } } as object)} className={D ? 'rounded-lg' : 'rounded-xl'}>
      <PluginCard card={card} dot={tone(dot)} board={view.boardColumns} onPress={() => onOpen(card.id)} onLongPress={() => onLongPress(card)} />
    </View>
  )
})

function Column({ col, list, width, plugin, view, openItem, onOpen, onMove, onLongPress }: { col: BoardColumnDef; list: CardDef[]; width?: number; plugin: string; view: BoardView; openItem: string | null; onOpen: (id: string) => void; onMove: (id: string, to: string) => void; onLongPress: (c: CardDef) => void }) {
  const ref = useRef<ComponentRef<typeof View>>(null)
  const over = useColumnDrop(ref, (id) => {
    const card = view.cards.find((c) => c.id === id)
    if (card && moveTargets(view, card.column).some((c) => c.id === col.id)) onMove(id, col.id)
  }, `application/x-hermes-plugin-${plugin}`)
  return (
    <View ref={ref} testID="plugin-column" className={cn('rounded-xl border border-border/60 bg-muted/40 web:transition-colors', !width && 'flex-1', over && 'border-primary/40 bg-primary/5')} style={width ? { width } : undefined}>
      <View className={cn('flex-row items-center gap-2 px-3', D ? 'h-9 pt-0.5' : 'h-10')}>
        <View className={cn('h-2 w-2 rounded-full', TONE_DOT[tone(col.tone)])} />
        <Text className={cn('font-medium text-foreground/90', D ? 'text-[12.5px]' : 'text-[13px]')} numberOfLines={1}>{col.label}</Text>
        <Text className={cn('font-medium tabular-nums text-muted-foreground', D ? 'text-[12.5px]' : 'text-[13px]')}>{list.length}</Text>
      </View>
      <FlatList
        data={list}
        keyExtractor={(c) => c.id}
        contentContainerClassName="gap-2 px-2 pb-2"
        renderItem={({ item }) => <DragCard card={item} plugin={plugin} view={view} dot={col.tone} open={item.id === openItem} onOpen={onOpen} onMove={onMove} onLongPress={onLongPress} />}
        ListEmptyComponent={<View className="rounded-lg border border-dashed border-border px-3 py-6"><Text className="text-center text-xs text-muted-foreground/70">{t('Keine Karten')}</Text></View>}
        removeClippedSubviews={false}
      />
    </View>
  )
}

/** Tablet / desktop: every column at least 240 px wide; more columns than fit scroll sideways. */
function Columns({ plugin, view, layout, openItem, onOpen, onMove }: Props) {
  const { width: win } = useWindowDimensions()
  const [avail, setAvail] = useState(0)
  const [sheet, setSheet] = useState<CardDef | null>(null)
  const lists = useMemo(() => byColumn(view), [view])
  const n = view.columns.length || 1
  const gap = 12
  const space = (avail || win) - 24 - gap * (n - 1)
  const min = layout === 'tablet' ? Math.max(240, (win - 36) / 2) : 240
  const colWidth = space / n >= min ? undefined : min
  const cols = view.columns.map((c) => <Column key={c.id} col={c} list={lists[c.id] || []} width={colWidth} plugin={plugin} view={view} openItem={openItem} onOpen={onOpen} onMove={onMove} onLongPress={(card) => { if (!D) setSheet(card) }} />)
  return (
    <View className="flex-1" onLayout={(e) => setAvail(e.nativeEvent.layout.width)}>
      {colWidth
        ? <ScrollView horizontal showsHorizontalScrollIndicator={!D} snapToInterval={layout === 'tablet' ? colWidth + gap : undefined} decelerationRate="fast" contentContainerClassName="flex-grow gap-3 p-3">{cols}</ScrollView>
        : <View className="flex-1 flex-row gap-3 p-3">{cols}</View>}
      <MoveSheet view={view} card={sheet} onClose={() => setSheet(null)} onMove={onMove} />
    </View>
  )
}

/**
 * Phone: over a pager with one list per column, the board's own column tabs when the view uses the board's
 * columns, else a row of column pills that scrolls when there are many.
 */
function PhoneBoard({ view, onOpen, onMove }: Props) {
  const lists = useMemo(() => byColumn(view), [view])
  const firstFilled = Math.max(0, view.columns.findIndex((c) => (lists[c.id] || []).length))
  const [page, setPage] = useState(firstFilled)
  const [sheet, setSheet] = useState<CardDef | null>(null)
  const pager = useRef<PagerHandle>(null)
  const pills = useRef<ScrollViewInstance>(null)
  const pillX = useRef<number[]>([])
  const position = useRef(new Animated.Value(firstFilled)).current
  const offset = useRef(new Animated.Value(0)).current
  useEffect(() => { pills.current?.scrollTo({ x: Math.max(0, (pillX.current[page] || 0) - 24), animated: true }) }, [page])
  const progress = useMemo(() => Animated.add(position, offset), [])
  const counts = useMemo(() => Object.fromEntries(view.columns.map((c) => [c.id, (lists[c.id] || []).length])), [view, lists])
  return (
    <View className="flex-1">
      {view.boardColumns ? (
        <ColumnTabs columns={view.columns.map((c) => ({ id: c.id, label: c.label, dot: TONE_DOT[tone(c.tone)] }))} counts={counts} pending={{}} page={page} progress={progress} onPick={(i) => { haptic('select'); setPage(i); pager.current?.setPage(i) }} />
      ) : (
      <View className="border-b border-border py-1.5">
        <ScrollView ref={pills} horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-1 px-2">
          {view.columns.map((c, i) => {
            const on = i === page
            return (
              <Pressable key={c.id} onLayout={(e) => { pillX.current[i] = e.nativeEvent.layout.x }} onPress={() => { haptic('select'); setPage(i); pager.current?.setPage(i) }} className={cn('h-10 flex-row items-center gap-1.5 rounded-lg px-3', on && 'bg-muted')} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${c.label} ${(lists[c.id] || []).length}`}>
                <View className={cn('h-2 w-2 rounded-full', TONE_DOT[tone(c.tone)])} />
                <Text className={cn('text-[13.5px] font-medium', on ? 'text-foreground' : 'text-muted-foreground')} numberOfLines={1}>{c.label}</Text>
                <Text className={cn('text-[13px] tabular-nums', on ? 'text-foreground/70' : 'text-muted-foreground/80')}>{(lists[c.id] || []).length}</Text>
              </Pressable>
            )
          })}
        </ScrollView>
      </View>
      )}
      <Pager ref={pager} initialPage={firstFilled} position={position} offset={offset} onPageSelected={(i) => { if (i !== page) { setPage(i); haptic('select') } }}>
        {view.columns.map((c) => (
          <View key={c.id} collapsable={false} className="flex-1">
            <FlatList
              data={lists[c.id] || []}
              keyExtractor={(x) => x.id}
              contentContainerStyle={{ paddingTop: 12, paddingBottom: 96 }}
              ItemSeparatorComponent={Gap}
              renderItem={({ item }) => <View className="px-4"><PluginCard card={item} dot={tone(c.tone)} board={view.boardColumns} onPress={() => onOpen(item.id)} onLongPress={() => { haptic('select'); setSheet(item) }} /></View>}
              ListEmptyComponent={<Text className="py-16 text-center text-muted-foreground">{t('Keine Karten in dieser Spalte.')}</Text>}
            />
          </View>
        ))}
      </Pager>
      <MoveSheet view={view} card={sheet} onClose={() => setSheet(null)} onMove={onMove} />
    </View>
  )
}
const Gap = () => <View className="h-2.5" />

export function GenericBoard(props: Props) {
  return props.layout === 'phone' ? <PhoneBoard {...props} /> : <Columns {...props} />
}
