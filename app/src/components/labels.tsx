// Bereiche, agents and labels in the UI (ADR 0024, 0025): the label chip and its dot, the board's chip filter
// bar (agents and labels), the pickers of the New Chat dialogs, an agent's logo tile and the Bereich switcher
// next to the brand.
import { useRef, type ComponentRef } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { ChevronDown, Settings2, Users, X } from 'lucide-react-native'
import { router } from 'expo-router'
import { DEFAULT_LABEL, GENERAL_BEREICH, type Bereich, type Label, type LabelColor, type ProjectProfile } from '@shared/labels'
import { Text } from '@/components/ui/text'
import { Icon } from '@/components/ui/icon'
import { Button } from '@/components/ui/button'
import { useMediaFile } from '@/components/Media'
import { Image } from 'expo-image'
import { profileAvatarUrl, setAgentFilter, setLabelFilter, switchBereich, toggleAgentFilter, toggleLabelFilter, useStore } from '@/lib/store'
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
/** A Bereich's name; Allgemein (the backend's name for the agents without one) in the app's language. */
export const bereichName = (b: Pick<Bereich, 'id' | 'name'>) => (b.id === GENERAL_BEREICH ? t('Allgemein') : b.name)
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
  const agents = useBereichAgents()
  const agentFilter = useStore((s) => s.agentFilter)
  const showLabels = supported && labels.length > 1
  if (!showLabels && agents.length < 2) return null
  return (
    <View className={cn('flex-row items-center border-b border-border bg-background', D ? 'h-11 pl-4 pr-2' : 'pl-2 pr-1')} testID="label-filter">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-1" contentContainerClassName={cn('items-center gap-1.5', D ? '' : 'py-1.5 pl-1')}>
        {agents.length > 1 && agents.map((a) => <AgentChip key={a.name} name={a.name} selected={agentFilter.includes(a.name)} onPress={() => toggleAgentFilter(a.name)} testID={`agent-filter-${a.name}`} />)}
        {agents.length > 1 && showLabels && <View className="mx-1 h-5 w-px bg-border" />}
        {showLabels && labels.map((l) => <LabelChip key={l.id} label={l} count={counts[l.id] ?? 0} selected={filter.includes(l.id)} onPress={() => toggleLabelFilter(l.id)} testID={`label-filter-${l.id}`} />)}
        {filter.length + agentFilter.length > 0 && (
          <Button variant="ghost" size="sm" onPress={() => { setLabelFilter([]); setAgentFilter([]) }} accessibilityLabel={t('Filter zurücksetzen')} testID="label-filter-reset">
            <Icon as={X} size={14} tone="muted-foreground" /><Text className="text-muted-foreground">{t('Alle')}</Text>
          </Button>
        )}
      </ScrollView>
      {agents.length > 0 && (
        <Button variant="ghost" size="icon-sm" onPress={() => router.push('/agents')} accessibilityLabel={t('Agenten und Gruppen')} testID="agents-open">
          <Icon as={Users} size={16} tone="muted-foreground" />
        </Button>
      )}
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
/** The agents of the active Bereich (ADR 0025); empty on an older backend. */
export const useBereichAgents = () => useStore((s) => s.agents?.agents ?? NONE)
const NONE: never[] = []
/** An agent's profile row by name (label, logo). */
export const useAgent = (name: string | undefined) => useStore((s) => s.profiles?.profiles.find((p) => p.name === name) ?? null)
export const agentName = (p: Pick<ProjectProfile, 'label' | 'name'> | null, name = '') => p?.label || p?.name || name

/** An agent as a filter chip: its logo and name. */
export function AgentChip({ name, selected, onPress, testID }: { name: string; selected?: boolean; onPress?: () => void; testID?: string }) {
  const p = useAgent(name)
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} accessibilityState={onPress ? { selected: !!selected } : undefined}
      accessibilityLabel={`${t('Agent')}: ${agentName(p, name)}`} testID={testID}
      className={cn('flex-row items-center gap-1.5 rounded-full border web:transition-colors', CHIP, D ? 'pl-1' : 'pl-1.5', selected ? 'border-primary/40 bg-primary/10' : 'border-border bg-background web:hover:bg-muted active:bg-muted')}>
      <ProjectLogo profile={p ?? { name, label: name, hasAvatar: false }} size={D ? 18 : 24} />
      <Text className={cn(CHIP_TEXT, 'font-medium', !selected && 'text-muted-foreground')} numberOfLines={1}>{agentName(p, name)}</Text>
    </Pressable>
  )
}

/** On a card: the agent it runs in, when the Bereich has several. */
export function CardAgent({ name }: { name?: string }) {
  const several = useStore((s) => (s.agents?.agents.length ?? 0) > 1)
  const p = useAgent(name)
  if (!several || !name) return null
  return <View accessibilityLabel={`${t('Agent')}: ${agentName(p, name)}`} testID="card-agent"><ProjectLogo profile={p ?? { name, label: name, hasAvatar: false }} size={D ? 14 : 16} /></View>
}

/** New Chat: the agent it runs in, the Bereich's lead preselected. Hidden with one agent. */
export function AgentPicker({ value, onChange, className }: { value: string; onChange: (name: string) => void; className?: string }) {
  const agents = useBereichAgents()
  if (agents.length < 2) return null
  return (
    <View className={cn('gap-1.5', className)} testID="agent-picker">
      <Text className={cn('text-muted-foreground', D ? 'text-xs' : 'text-sm')}>{t('Agent')}</Text>
      <View className="flex-row flex-wrap gap-1.5">
        {agents.map((a) => <AgentChip key={a.name} name={a.name} selected={value === a.name} onPress={() => onChange(a.name)} testID={`agent-pick-${a.name}`} />)}
      </View>
    </View>
  )
}
/** The lead of the active Bereich: New Chat's default agent. */
export const useLeadAgent = () => useStore((s) => s.agents?.lead ?? '')

/**
 * The brand next to the logo: the active Bereich with its lead's logo, a menu of the others. With one
 * Bereich and one agent it reads "Hermes UI" like before.
 */
export function ProjectSwitcher({ size = 24 }: { size?: number }) {
  const bereiche = useStore((s) => s.bereiche)
  const agents = useStore((s) => s.agents)
  const lead = useAgent(agents?.lead)
  const ref = useRef<ComponentRef<typeof Pressable>>(null)
  const several = !!bereiche && bereiche.bereiche.length > 1
  const active = bereiche?.bereiche.find((b) => b.id === bereiche.active)
  const named = !!active && (several || (agents?.agents.length ?? 0) > 1)
  const name = named ? bereichName(active) : 'Hermes UI'
  const open = () => {
    if (!bereiche || !D) { showSettings('bereiche'); return }
    const items = [
      { id: 'h', text: t('Bereiche'), header: true },
      ...bereiche.bereiche.map((b) => ({ id: `b:${b.id}`, text: bereichName(b), checked: b.id === bereiche.active, enabled: !!b.lead })),
      '-' as const,
      { id: 'manage', text: t('Bereiche verwalten …') },
      { id: 'agents', text: t('Agenten verwalten …') },
    ]
    ref.current?.measureInWindow((x, y, _w, h) => openMenu(items, { x, y: y + h + 4, width: 240 }, (id) => {
      if (id.startsWith('b:')) switchBereich(id.slice(2))
      else showSettings(id === 'agents' ? 'projects' : 'bereiche')
    }))
  }
  return (
    <Pressable ref={ref} onPress={open} accessibilityRole="button" accessibilityLabel={`${t('Bereich')}: ${name}`} testID="project-switcher" className="flex-row items-center gap-2 rounded-md web:hover:opacity-80">
      <ProjectLogo profile={named || (lead && !lead.isDefault) ? lead : null} size={size} />
      <Text className={cn('font-semibold tracking-tight', D ? 'text-sm' : 'text-title')} numberOfLines={1}>{name}</Text>
      {several && <Icon as={ChevronDown} size={D ? 14 : 16} tone="muted-foreground" />}
    </Pressable>
  )
}
