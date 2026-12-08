// Projects and labels in the UI (ADR 0024): the label chip and its dot, the board's chip filter bar, the
// label picker of the New Chat dialogs, a project's logo tile and the project switcher next to the brand.
import { useRef, type ComponentRef } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { ChevronDown, Settings2, X } from 'lucide-react-native'
import { DEFAULT_LABEL, type Label, type LabelColor, type ProjectProfile } from '@shared/labels'
import { Text } from '@/components/ui/text'
import { Icon } from '@/components/ui/icon'
import { Button } from '@/components/ui/button'
import { useMediaFile } from '@/components/Media'
import { Image } from 'expo-image'
import { profileAvatarUrl, setLabelFilter, switchProject, toggleLabelFilter, useStore } from '@/lib/store'
import { openMenu } from '@/lib/menu'
import { showSettings } from '@/lib/nav'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'

// Class names spelled out per key, so Tailwind finds them (tailwind.config.js: colors.label).
const DOT: Record<LabelColor, string> = {
  gray: 'bg-label-gray', red: 'bg-label-red', orange: 'bg-label-orange', amber: 'bg-label-amber', green: 'bg-label-green',
  teal: 'bg-label-teal', blue: 'bg-label-blue', indigo: 'bg-label-indigo', purple: 'bg-label-purple', pink: 'bg-label-pink',
}
const TINT: Record<LabelColor, string> = {
  gray: 'border-label-gray/40 bg-label-gray/15', red: 'border-label-red/40 bg-label-red/15', orange: 'border-label-orange/40 bg-label-orange/15',
  amber: 'border-label-amber/40 bg-label-amber/15', green: 'border-label-green/40 bg-label-green/15', teal: 'border-label-teal/40 bg-label-teal/15',
  blue: 'border-label-blue/40 bg-label-blue/15', indigo: 'border-label-indigo/40 bg-label-indigo/15', purple: 'border-label-purple/40 bg-label-purple/15',
  pink: 'border-label-pink/40 bg-label-pink/15',
}
// Touch screens: 44 px chips; the desktop: the board's dense chip.
const CHIP = D ? 'h-7 px-2.5' : 'h-11 px-3.5'
const CHIP_TEXT = D ? 'text-xs' : 'text-dense'

export const labelName = (l: Pick<Label, 'name' | 'isDefault'>) => (l.isDefault ? t('Default') : l.name)
/** The labels of the active project; Default first. */
export const useLabels = () => useStore((s) => s.labels.labels)
export function useLabel(id: string | undefined) {
  return useStore((s) => s.labels.labels.find((l) => l.id === (id || DEFAULT_LABEL)))
}

export function LabelDot({ color, className }: { color: LabelColor; className?: string }) {
  return <View className={cn('h-2 w-2 rounded-full', DOT[color], className)} />
}

/** A label as a chip: dot and name; `selected` fills it with the label's tint. */
export function LabelChip({ label, selected, count, onPress, testID }: { label: Label; selected?: boolean; count?: number; onPress?: () => void; testID?: string }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityState={onPress ? { selected: !!selected } : undefined}
      accessibilityLabel={labelName(label)}
      testID={testID}
      className={cn('flex-row items-center gap-1.5 rounded-full border web:transition-colors', CHIP, selected ? TINT[label.color] : 'border-border bg-background web:hover:bg-muted active:bg-muted')}
    >
      <LabelDot color={label.color} />
      <Text className={cn(CHIP_TEXT, 'font-medium', !selected && 'text-muted-foreground')} numberOfLines={1}>{labelName(label)}</Text>
      {count != null && <Text className={cn(CHIP_TEXT, 'tabular-nums text-muted-foreground')}>{count}</Text>}
    </Pressable>
  )
}

/** On a card: the label it was started with (Default is left out, it is every unlabelled chat). */
export function CardLabel({ id }: { id?: string }) {
  const label = useLabel(id)
  if (!label || label.isDefault) return null
  return (
    <View className="max-w-[50%] flex-row items-center gap-1" accessibilityLabel={`${t('Label')}: ${label.name}`} testID="card-label">
      <LabelDot color={label.color} className="h-1.5 w-1.5" />
      <Text className={cn('shrink text-muted-foreground', D ? 'text-meta' : 'text-xs')} numberOfLines={1}>{label.name}</Text>
    </View>
  )
}

/**
 * The board's chip filter: labels combine with OR, the counts are over all chats of the project (not just
 * the loaded cards). The gear to the labels' settings sits outside the scrolling row, so it never scrolls away.
 */
export function LabelFilterBar() {
  const labels = useLabels()
  const filter = useStore((s) => s.labelFilter)
  const counts = useStore((s) => s.labelCounts)
  const supported = useStore((s) => s.labels.supported)
  if (!supported || labels.length < 2) return null
  return (
    <View className={cn('flex-row items-center border-b border-border bg-background', D ? 'h-11 pl-4 pr-2' : 'pl-2 pr-1')} testID="label-filter">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-1" contentContainerClassName={cn('items-center gap-1.5', D ? '' : 'py-1.5 pl-1')}>
        {labels.map((l) => <LabelChip key={l.id} label={l} count={counts[l.id] ?? 0} selected={filter.includes(l.id)} onPress={() => toggleLabelFilter(l.id)} testID={`label-filter-${l.id}`} />)}
        {filter.length > 0 && (
          <Button variant="ghost" size="sm" onPress={() => setLabelFilter([])} accessibilityLabel={t('Filter zurücksetzen')} testID="label-filter-reset">
            <Icon as={X} size={14} tone="muted-foreground" /><Text className="text-muted-foreground">{t('Alle')}</Text>
          </Button>
        )}
      </ScrollView>
      <Button variant="ghost" size="icon-sm" onPress={() => showSettings('labels')} accessibilityLabel={t('Labels verwalten')} testID="label-filter-settings">
        <Icon as={Settings2} size={16} tone="muted-foreground" />
      </Button>
    </View>
  )
}

/** New Chat: exactly one label, Default preselected. It cannot be changed once the chat exists. */
export function LabelPicker({ value, onChange, className }: { value: string; onChange: (id: string) => void; className?: string }) {
  const labels = useLabels()
  const supported = useStore((s) => s.labels.supported)
  if (!supported || labels.length < 2) return null
  return (
    <View className={cn('gap-1.5', className)} testID="label-picker">
      <Text className={cn('text-muted-foreground', D ? 'text-xs' : 'text-sm')}>{t('Label (später nicht änderbar)')}</Text>
      <View className="flex-row flex-wrap gap-1.5">
        {labels.map((l) => <LabelChip key={l.id} label={l} selected={value === l.id} onPress={() => onChange(l.id)} testID={`label-pick-${l.id}`} />)}
      </View>
    </View>
  )
}

const initial = (p: Pick<ProjectProfile, 'label' | 'name'>) => (p.label || p.name).trim().charAt(0).toUpperCase() || 'H'

/** A project's logo (profiles.set_asset), else its initial on the primary tile. */
export function ProjectLogo({ profile, size = 24 }: { profile: Pick<ProjectProfile, 'name' | 'label' | 'hasAvatar'> | null; size?: number }) {
  const rev = useStore((s) => s.avatarRev)
  const tile = { width: size, height: size, borderRadius: Math.round(size / 4) }
  if (profile?.hasAvatar) return <AvatarImage key={`${profile.name}:${rev}`} url={profileAvatarUrl(profile.name, rev)} style={tile} fallback={initial(profile)} />
  return <Initial style={tile} text={profile ? initial(profile) : 'H'} />
}
function Initial({ style, text }: { style: object; text: string }) {
  return <View className="items-center justify-center bg-primary" style={style}><Text className="text-meta font-bold text-primary-foreground">{text}</Text></View>
}
function AvatarImage({ url, style, fallback }: { url: string; style: object; fallback: string }) {
  const { uri, error } = useMediaFile(url)
  if (error) return <Initial style={style} text={fallback} />
  return <View className="overflow-hidden bg-muted" style={style}>{uri && <Image source={{ uri }} style={{ width: '100%', height: '100%' }} contentFit="cover" />}</View>
}

export const useActiveProject = () => useStore((s) => s.profiles?.profiles.find((p) => p.active) ?? null)

/**
 * The brand next to the logo: the active project, a menu of the others on the desktop. With one project
 * and nothing to switch to it reads "Hermes UI" like before.
 */
export function ProjectSwitcher({ size = 24 }: { size?: number }) {
  const profiles = useStore((s) => s.profiles)
  const active = useActiveProject()
  const ref = useRef<ComponentRef<typeof Pressable>>(null)
  const several = !!profiles && profiles.profiles.length > 1
  const named = !!active && (several || !active.isDefault)
  const name = named ? active.label || active.name : 'Hermes UI'
  const open = () => {
    if (!profiles?.supported || !D) { showSettings('projects'); return }
    const items = [
      { id: 'h', text: t('Projekte'), header: true },
      ...profiles.profiles.map((p) => ({ id: `p:${p.name}`, text: p.label || p.name, checked: p.active })),
      '-' as const,
      { id: 'new', text: t('Neues Projekt …') },
      { id: 'manage', text: t('Projekte verwalten …') },
    ]
    ref.current?.measureInWindow((x, y, _w, h) => openMenu(items, { x, y: y + h + 4, width: 240 }, (id) => {
      if (id.startsWith('p:')) switchProject(id.slice(2))
      else showSettings('projects')
    }))
  }
  return (
    <Pressable ref={ref} onPress={open} accessibilityRole="button" accessibilityLabel={`${t('Projekt')}: ${name}`} testID="project-switcher" className="flex-row items-center gap-2 rounded-md web:hover:opacity-80">
      <ProjectLogo profile={named ? active : null} size={size} />
      <Text className={cn('font-semibold tracking-tight', D ? 'text-sm' : 'text-title')} numberOfLines={1}>{name}</Text>
      {several && <Icon as={ChevronDown} size={D ? 14 : 16} tone="muted-foreground" />}
    </Pressable>
  )
}
