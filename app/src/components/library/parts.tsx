// Building blocks of the Skills & MCPs tab, made of the app's own pieces (ui/*): the panel that holds
// details and dialogs (a side sheet like the thread pane or the web UI's dialog on wide screens, a
// full-screen screen on phones), target badges and pickers, the diff view of a sync preview.
import { useEffect, useRef, type ReactNode } from 'react'
import { Modal, Pressable, ScrollView, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowLeft, Check, X } from 'lucide-react-native'
import type { CopyStatus, LibraryTarget, McpRow, SkillRow } from '@shared/library'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Badge, type BadgeVariant } from '@/components/ui/badge'
import { CARD_SHELL } from '@/components/ui/card'
import { DIALOG, DialogHeader, OVERLAY } from '@/components/ui/dialog'
import { SectionLabel } from '@/components/ui/section-label'
import type { Tone } from '@/components/ui/tone'
import { useLayer } from '@/lib/nav'
import { useKeydown, isWebDesktop as D } from '@/lib/web-input'
import { shadow } from '@/lib/shadow'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/haptics'
import { t } from '@/lib/i18n'

const anim = (kind: 'overlay' | 'dialog' | 'sheet') => ({ dataSet: { hkAnim: kind } }) as object
/** Wide layout (side sheet / dialogs) from this width on. */
export const useWide = () => useWindowDimensions().width >= 700

/** Whether an item is on somewhere (a copy that is not switched off). */
export const isOn = (r: SkillRow | McpRow) => Object.values(r.status).some((s) => s === 'same' || s === 'different')
/** An item's status dot: out of sync warning, on success, off idle grey. */
export const itemTone = (r: SkillRow | McpRow): Tone => (r.outOfSync ? 'warning' : isOn(r) ? 'success' : 'default')

// Open panels, newest last: Esc closes only the top one (a sync dialog over the detail sheet).
const stack: object[] = []

/**
 * A detail sheet or a dialog. Wide: a side sheet on the right (`side`, the thread pane's header) or the
 * web UI's dialog, over the app's backdrop; phone: a full-screen screen with a back button (the plugin
 * detail's header). Esc and the backdrop close it.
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
  const sub = typeof subtitle === 'string' ? <Text className={cn('text-muted-foreground', wide && !side ? 'text-sm' : 'text-xs')}>{subtitle}</Text> : subtitle
  const head = !wide ? (
    <View className="flex-row items-center gap-1 border-b border-border px-1 pb-1" style={{ paddingTop: insets.top + 2 }}>
      <Button variant="ghost" size="icon" onPress={onClose} accessibilityLabel={t('Zurück')} testID="panel-close"><Icon as={ArrowLeft} /></Button>
      <View className="min-w-0 flex-1 pr-3">
        {typeof title === 'string' ? <Text className="text-base font-semibold" numberOfLines={1}>{title}</Text> : title}
        {sub}
      </View>
    </View>
  ) : side ? (
    <View className="flex-row items-start gap-1 border-b border-border px-2 py-2">
      <View className="min-w-0 flex-1 gap-0.5 pl-2 pt-1">
        {typeof title === 'string' ? <Text className="text-touch font-semibold leading-5" numberOfLines={2}>{title}</Text> : title}
        {sub}
      </View>
      <Button variant="ghost" size="icon-sm" onPress={onClose} accessibilityLabel={t('Schließen')} testID="panel-close" {...({ dataSet: { tip: `${t('Schließen')}  Esc` } } as object)}><Icon as={X} size={16} /></Button>
    </View>
  ) : <DialogHeader title={title} subtitle={sub} onClose={onClose} closeTestID="panel-close" />
  const body = (
    <>
      {head}
      <ScrollView className="flex-1" contentContainerClassName={wide && !side ? 'gap-5 px-4 pb-4 pt-4' : 'gap-5 p-4'} keyboardShouldPersistTaps="handled">{children}</ScrollView>
      {footer && <View className={cn('flex-row items-center justify-end gap-2 border-t border-border px-4', wide ? 'py-3' : 'pt-3')} style={wide ? undefined : { paddingBottom: insets.bottom + 12 }}>{footer}</View>}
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
      <Pressable {...anim('overlay')} className={OVERLAY} onPress={onClose} accessibilityRole="none" />
      <View
        {...anim(side ? 'sheet' : 'dialog')}
        testID={testID}
        className={side ? 'h-full overflow-hidden border-l border-border bg-background' : cn(DIALOG, 'max-h-[88%] max-w-[94%]')}
        style={[{ width }, shadow('lg')]}
      >
        {body}
      </View>
    </View>
  )
}

/** A block with the app's small uppercase heading (settings, plugin details). */
export function Section({ title, right, children, testID }: { title: string; right?: ReactNode; children: ReactNode; testID?: string }) {
  return (
    <View className="gap-2" testID={testID}>
      <View className="min-h-7 flex-row items-center gap-2">
        <SectionLabel className="flex-1 px-0.5">{title}</SectionLabel>
        {right}
      </View>
      {children}
    </View>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <View className="gap-1.5">
      <Text className={cn('font-medium', D ? 'text-dense' : 'text-sm')}>{label}</Text>
      {children}
      {!!hint && <Text className="text-xs text-muted-foreground">{hint}</Text>}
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
const STATUS_BADGE: Record<CopyStatus, BadgeVariant> = { same: 'success', different: 'warning', missing: 'muted', disabled: 'outline' }

/** The targets an item is on, as the board's chips (ui/badge sm); a different version in warning, off struck through. */
export function TargetBadges({ targets, status, max = 5 }: { targets: LibraryTarget[]; status: Record<string, CopyStatus>; max?: number }) {
  const present = targets.filter((tg) => status[tg.id] && status[tg.id] !== 'missing')
  return (
    <View className="flex-row flex-wrap items-center gap-1">
      {present.slice(0, max).map((tg) => {
        const s = status[tg.id]
        return (
          <Badge key={tg.id} size="sm" variant={s === 'different' ? 'warning' : 'muted'} className={cn('max-w-full', s === 'disabled' && 'opacity-60')}
            {...({ dataSet: { tip: `${tg.label}: ${t(STATUS_TEXT[s])}` } } as object)} accessibilityLabel={`${tg.label}: ${t(STATUS_TEXT[s])}`}>
            <Text className={cn('shrink', s === 'disabled' && 'line-through')} numberOfLines={1}>{shortLabel(tg)}</Text>
          </Badge>
        )
      })}
      {present.length > max && <Text className="text-meta text-muted-foreground">+{present.length - max}</Text>}
    </View>
  )
}

/** State of one copy as a badge. */
export function StatusPill({ status }: { status: CopyStatus }) {
  return <Badge variant={STATUS_BADGE[status]}><Text>{t(STATUS_TEXT[status])}</Text></Badge>
}

/** A small toggle chip (filters, target choice): the settings' choice look (primary border and tint when on). */
export function Chip({ on, label, onPress, count, tone, testID, disabled }: { on: boolean; label: string; onPress: () => void; count?: number; tone?: 'warning'; testID?: string; disabled?: boolean }) {
  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      onPress={() => { haptic('select'); onPress() }}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on, disabled }}
      className={cn('flex-row items-center gap-1.5 rounded-full border web:transition-colors', D ? 'h-7 px-2.5' : 'h-9 px-3',
        on ? (tone === 'warning' ? 'border-warning bg-warning/10' : 'border-primary bg-primary/10') : 'border-border bg-background web:hover:bg-muted', disabled && 'opacity-50')}
    >
      {on && <Icon as={Check} size={12} tone={tone === 'warning' ? 'warning-foreground' : 'primary'} />}
      <Text className={cn(D ? 'text-xs' : 'text-dense', on ? 'font-medium' : 'text-muted-foreground')}>{label}</Text>
      {count != null && <Text className="text-meta tabular-nums text-muted-foreground">{count}</Text>}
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

/** Unified-diff lines of a sync preview, in a code block's box; added lines success, removed destructive. */
export function DiffView({ lines }: { lines: string[] }) {
  if (!lines.length) return null
  return (
    <View className="overflow-hidden rounded-xl border border-border bg-card py-1" testID="diff">
      {lines.slice(0, 200).map((l, i) => (
        <Text key={i} selectable className={cn('px-3 font-mono text-xs leading-5',
          l === '@@' ? 'bg-muted text-muted-foreground' : l[0] === '+' ? 'bg-success/10 text-success-foreground' : l[0] === '-' ? 'bg-destructive/10 text-destructive' : 'text-foreground/80')}>
          {l === '@@' ? '⋯' : `${l[0] === ' ' ? ' ' : l[0]} ${l.slice(1)}`}
        </Text>
      ))}
    </View>
  )
}

/** A placeholder in the board card's shell while the inventory loads. */
export function SkeletonCard() {
  return (
    <View className={cn(CARD_SHELL, 'gap-2.5')}>
      <View className="flex-row items-center gap-2">
        <View className="h-2 w-2 rounded-full bg-accent" />
        <View className="h-3 w-1/3 rounded-sm bg-accent" />
      </View>
      <View className="h-2.5 w-4/5 rounded-sm bg-accent/70" />
      <View className="flex-row gap-1"><View className="h-4 w-12 rounded-md bg-accent/70" /><View className="h-4 w-14 rounded-md bg-accent/70" /></View>
    </View>
  )
}

/** Keeps a value in sync with a prop that may change while the component stays mounted. */
export function useReset(fn: () => void, deps: unknown[]) {
  useEffect(fn, deps)
}
