// Settings in the wide layout: an area of the home screen under the same header as Board and Inbox
// (DesktopHome). The sections on the left, the open one on the right at a readable width (720 px); a
// plugin's settings open in the same place, with "Plugins ›" to go back. Esc goes back one level.
import { Pressable, ScrollView, View } from 'react-native'
import { Text } from '@/components/ui/text'
import { Icon } from '@/components/ui/icon'
import { SETTINGS_SECTIONS, showSettings, type SettingsNav } from '@/lib/nav'
import { useStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { SECTION_META, SectionContent } from './sections'
import { PluginSettingsPage } from './PluginSettingsPage'

function NavItem({ id, active, count }: { id: SettingsNav['section']; active: boolean; count?: number }) {
  const meta = SECTION_META[id]
  return (
    <Pressable
      onPress={() => showSettings(id)}
      className={cn('h-8 flex-row items-center gap-2.5 rounded-md px-2.5 web:transition-colors', active ? 'bg-muted' : 'web:hover:bg-muted/50')}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      aria-selected={active}
      testID={`settings-nav-${id}`}
    >
      <Icon as={meta.icon} size={15} tone={active ? 'foreground' : 'muted-foreground'} />
      <Text className={cn('flex-1 text-dense', active ? 'font-medium' : 'text-muted-foreground')}>{t(meta.label)}</Text>
      {!!count && <Text className="text-meta tabular-nums text-muted-foreground">{count}</Text>}
    </Pressable>
  )
}

export function SettingsShell({ nav }: { nav: SettingsNav }) {
  const plugins = useStore((s) => s.plugins.length)
  return (
    <View className="flex-1 flex-row" testID="settings-shell">
      <View className="w-60 gap-0.5 border-r border-border px-3 py-4" accessibilityRole="tablist">
        <Text className="px-2.5 pb-2 text-label font-semibold text-muted-foreground">{t('Einstellungen')}</Text>
        {SETTINGS_SECTIONS.map((s) => <NavItem key={s} id={s} active={nav.section === s} count={s === 'plugins' ? plugins : undefined} />)}
      </View>
      <ScrollView className="flex-1" contentContainerClassName="mx-auto w-full max-w-content px-8 pb-16 pt-8" keyboardShouldPersistTaps="handled">
        {nav.plugin
          ? <PluginSettingsPage key={nav.plugin} id={nav.plugin} />
          : <SectionContent key={nav.section} section={nav.section} />}
      </ScrollView>
    </View>
  )
}
