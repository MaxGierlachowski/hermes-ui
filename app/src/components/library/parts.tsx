// Building blocks of the Skills & MCPs tab: the panel that holds details and dialogs (a side sheet or a
// centred dialog on wide screens, a full-screen sheet on phones), item tiles, target badges and pickers,
// the diff view of a sync preview.
import { useEffect, useRef, type ReactNode } from 'react'
import { Modal, Pressable, ScrollView, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check, X } from 'lucide-react-native'
import type { CopyStatus, LibraryTarget } from '@shared/library'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { useLayer } from '@/lib/nav'
import { useKeydown, isWebDesktop as D } from '@/lib/web-input'
import { shadow } from '@/lib/shadow'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/haptics'
import { t } from '@/lib/i18n'

const anim = (kind: 'overlay' | 'dialog' | 'sheet') => ({ dataSet: { hkAnim: kind } }) as object
/** Wide layout (side sheet / dialogs) from this width on. */
export const useWide = () => useWindowDimensions().width >= 700

// Open panels, newest last: Esc closes only the top one (a sync dialog over the detail sheet).
const stack: object[] = []

/**
 * A detail sheet or a dialog. Wide: a side sheet on the right (`side`) or a centred dialog, over a
 * dimmed backdrop; phone: a full-screen sheet. Esc and the backdrop close it.
 */
export function Panel({ open, onClose, side, title, subtitle, children, footer, testID, width = 560 }: { open: boolean; onClose: () => void; side?: boolean; title: ReactNode; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode; testID?: string; width?: number }) {
  const wide = useWide()
  const insets = useSafeAreaInsets()
  const me = useRef({}).current
  useLayer(open)
  useEffect(() => {
    if (!open) return
    stack.push(me)
    return () => { stack.splice(stack.indexOf(me), 1) }
  }, [open])
  useKeydown((e) => { if (open && e.key === 'Escape' && stack.at(-1) === me) { e.preventDefault(); onClose() } })
  if (!open) return null
  const head = (
    <View className={cn('flex-row items-start gap-3 border-b border-border', wide ? 'px-5 py-4' : 'px-4 pb-3')} style={wide ? undefined : { paddingTop: insets.top + 8 }}>
      <View className="min-w-0 flex-1 gap-1">
        {typeof title === 'string' ? <Text className={cn('font-semibold tracking-tight', wide ? 'text-base' : 'text-lg')} numberOfLines={1}>{title}</Text> : title}
        {typeof subtitle === 'string' ? <Text className="text-sm text-muted-foreground">{subtitle}</Text> : subtitle}
      </View>
      <Button variant="ghost" size="icon-sm" onPress={onClose} accessibilityLabel={t('Schließen')} testID="panel-close"><Icon as={X} size={16} /></Button>
    </View>
  )
  const body = (
    <>
      {head}
      <ScrollView className="flex-1" contentContainerClassName={wide ? 'gap-5 px-5 py-5' : 'gap-5 px-4 py-4'} keyboardShouldPersistTaps="handled">{children}</ScrollView>
      {footer && <View className={cn('flex-row items-center justify-end gap-2 border-t border-border', wide ? 'px-5 py-3' : 'px-4 pt-3')} style={wide ? undefined : { paddingBottom: insets.bottom + 12 }}>{footer}</View>}
    </>
  )
  if (!wide) {
    return (
      <Modal visible animationType="slide" onRequestClose={onClose} presentationStyle="fullScreen">
        <View className="flex-1 bg-background" testID={testID}>{body}</View>
      </Modal>
    )
  }
  return (
    <View className={cn('absolute inset-0 z-40', side ? 'flex-row justify-end' : 'items-center justify-center')}>
      <Pressable {...anim('overlay')} className="absolute inset-0 bg-black/10 web:backdrop-blur-[1px] dark:bg-black/40" onPress={onClose} accessibilityRole="none" />
      <View
        {...anim(side ? 'sheet' : 'dialog')}
        testID={testID}
        className={cn('overflow-hidden border-border bg-popover', side ? 'h-full border-l' : 'max-h-[88%] max-w-[94%] rounded-xl border')}
        style={[{ width }, shadow('lg')]}
      >
        {body}
      </View>
    </View>
  )
}

/** A section with a small uppercase heading. */
export function Section({ title, right, children, testID }: { title: string; right?: ReactNode; children: ReactNode; testID?: string }) {
  return (
    <View className="gap-2" testID={testID}>
      <View className="flex-row items-center gap-2">
        <Text className="flex-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</Text>
        {right}
      </View>
      {children}
    </View>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <View className="gap-1.5">
      <Text className={cn('font-medium', D ? 'text-[13px]' : 'text-sm')}>{label}</Text>
      {children}
      {!!hint && <Text className="text-xs text-muted-foreground">{hint}</Text>}
    </View>
  )
}

// Tile colours: a soft tint per name, the same in every list.
const TINTS = ['bg-indigo-500/15', 'bg-emerald-500/15', 'bg-amber-500/15', 'bg-sky-500/15', 'bg-rose-500/15', 'bg-violet-500/15', 'bg-teal-500/15', 'bg-orange-500/15']
const INKS = ['text-indigo-600 dark:text-indigo-300', 'text-emerald-600 dark:text-emerald-300', 'text-amber-700 dark:text-amber-300', 'text-sky-600 dark:text-sky-300', 'text-rose-600 dark:text-rose-300', 'text-violet-600 dark:text-violet-300', 'text-teal-600 dark:text-teal-300', 'text-orange-600 dark:text-orange-300']
const tint = (name: string) => { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % TINTS.length }

/** The item's initial on a tinted tile (skills round-cornered, servers a little squarer). */
export function ItemTile({ name, kind, size = 36 }: { name: string; kind: 'skill' | 'mcp'; size?: number }) {
  const i = tint(name)
  return (
    <View className={cn('items-center justify-center', TINTS[i], kind === 'skill' ? 'rounded-xl' : 'rounded-lg')} style={{ width: size, height: size }}>
      <Text className={cn('font-semibold', INKS[i])} style={{ fontSize: size * 0.42 }}>{name.slice(0, 1).toUpperCase()}</Text>
    </View>
  )
}

/** Short name of a target for badges: "Hermes", a profile name, "Claude", a provider's name, "Codex". */
export function shortLabel(tg: LibraryTarget) {
  if (tg.kind === 'hermes') return tg.profile || 'Hermes'
  if (tg.kind === 'codex') return tg.id === 'codex' ? 'Codex' : tg.label
  if (tg.id === 'claude') return 'Claude'
  return tg.label.replace(/^Claude\s*[(·-]\s*/i, '').replace(/\)$/, '') || tg.label
}

export const STATUS_TEXT: Record<CopyStatus, string> = { same: 'Synchron', different: 'Weicht ab', missing: 'Fehlt', disabled: 'Aus' }

/** The targets an item is on, coloured by their copy's state (a different version amber, off struck through). */
export function TargetBadges({ targets, status, max = 5 }: { targets: LibraryTarget[]; status: Record<string, CopyStatus>; max?: number }) {
  const present = targets.filter((tg) => status[tg.id] && status[tg.id] !== 'missing')
  return (
    <View className="flex-row flex-wrap items-center gap-1">
      {present.slice(0, max).map((tg) => {
        const s = status[tg.id]
        return (
          <View key={tg.id} className={cn('rounded-md border px-1.5 py-px', s === 'different' ? 'border-amber-500/50 bg-amber-500/10' : 'border-border bg-muted/60', s === 'disabled' && 'opacity-60')}
            {...({ dataSet: { tip: `${tg.label}: ${t(STATUS_TEXT[s])}` } } as object)} accessibilityLabel={`${tg.label}: ${t(STATUS_TEXT[s])}`}>
            <Text className={cn('text-[11px] font-medium', s === 'different' ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground', s === 'disabled' && 'line-through')}>{shortLabel(tg)}</Text>
          </View>
        )
      })}
      {present.length > max && <Text className="text-[11px] text-muted-foreground">+{present.length - max}</Text>}
    </View>
  )
}

/** State of one copy as a pill. */
export function StatusPill({ status }: { status: CopyStatus }) {
  const tone = { same: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300', different: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', missing: 'bg-muted text-muted-foreground', disabled: 'bg-muted text-muted-foreground' }[status]
  return <View className={cn('rounded-full px-2 py-0.5', tone.split(' ')[0])}><Text className={cn('text-[11px] font-medium', tone.split(' ').slice(1).join(' '))}>{t(STATUS_TEXT[status])}</Text></View>
}

/** A small toggle chip (filters, target choice). */
export function Chip({ on, label, onPress, count, tone, testID, disabled }: { on: boolean; label: string; onPress: () => void; count?: number; tone?: 'warning'; testID?: string; disabled?: boolean }) {
  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      onPress={() => { haptic('select'); onPress() }}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on, disabled }}
      className={cn('flex-row items-center gap-1.5 rounded-full border web:transition-colors', D ? 'h-7 px-2.5' : 'h-9 px-3',
        on ? (tone === 'warning' ? 'border-amber-500/60 bg-amber-500/15' : 'border-primary/50 bg-primary/10') : 'border-border bg-background web:hover:bg-muted', disabled && 'opacity-50')}
    >
      {on && <Icon as={Check} size={12} tone="primary" color={tone === 'warning' ? '#d97706' : undefined} />}
      <Text className={cn(D ? 'text-xs' : 'text-[13px]', on ? 'font-medium' : 'text-muted-foreground')}>{label}</Text>
      {count != null && <Text className="text-[11px] tabular-nums text-muted-foreground">{count}</Text>}
    </Pressable>
  )
}

/** Which targets to write to: one chip per target (off providers marked), "all" as a shortcut. */
export function TargetPicker({ targets, value, onChange, exclude = [] }: { targets: LibraryTarget[]; value: string[]; onChange: (v: string[]) => void; exclude?: string[] }) {
  const list = targets.filter((tg) => !exclude.includes(tg.id))
  const all = list.length > 0 && list.every((tg) => value.includes(tg.id))
  return (
    <View className="flex-row flex-wrap gap-1.5" testID="target-picker">
      {list.map((tg) => (
        <Chip key={tg.id} testID={`target-${tg.id}`} on={value.includes(tg.id)} disabled={!tg.writable}
          label={`${tg.label}${tg.enabled ? '' : ` (${t('aus')})`}`}
          onPress={() => onChange(value.includes(tg.id) ? value.filter((x) => x !== tg.id) : [...value, tg.id])} />
      ))}
      {list.length > 2 && <Chip on={all} label={t('Alle')} onPress={() => onChange(all ? [] : list.filter((tg) => tg.writable).map((tg) => tg.id))} />}
    </View>
  )
}

/** Unified-diff lines of a sync preview. */
export function DiffView({ lines }: { lines: string[] }) {
  if (!lines.length) return null
  return (
    <View className="overflow-hidden rounded-lg border border-border bg-muted/30" testID="diff">
      {lines.slice(0, 200).map((l, i) => (
        <Text key={i} selectable className={cn('px-2.5 font-mono text-[11.5px] leading-[18px]',
          l === '@@' ? 'bg-muted text-muted-foreground' : l[0] === '+' ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300' : l[0] === '-' ? 'bg-rose-500/10 text-rose-800 dark:text-rose-300' : 'text-foreground/80')}>
          {l === '@@' ? '⋯' : `${l[0] === ' ' ? ' ' : l[0]} ${l.slice(1)}`}
        </Text>
      ))}
    </View>
  )
}

/** A placeholder card while the inventory loads. */
export function SkeletonCard({ row }: { row?: boolean }) {
  return (
    <View className={cn('gap-3 border border-border/70 bg-card p-4', row ? 'rounded-none border-x-0 border-t-0' : 'rounded-xl')}>
      <View className="flex-row items-center gap-3">
        <View className="h-9 w-9 rounded-xl bg-muted" />
        <View className="flex-1 gap-1.5"><View className="h-3 w-1/3 rounded bg-muted" /><View className="h-2.5 w-2/3 rounded bg-muted/70" /></View>
      </View>
      <View className="flex-row gap-1"><View className="h-4 w-12 rounded bg-muted/70" /><View className="h-4 w-14 rounded bg-muted/70" /></View>
    </View>
  )
}

/** Keeps a value in sync with a prop that may change while the component stays mounted. */
export function useReset(fn: () => void, deps: unknown[]) {
  useEffect(fn, deps)
}
