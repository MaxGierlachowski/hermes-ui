import { useEffect } from 'react'
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronRight } from 'lucide-react-native'
import { Text } from '@/components/ui/text'
import { Icon } from '@/components/ui/icon'
import { Card } from '@/components/ui/card'
import { SECTION_META, SectionContent, sectionLabel } from '@/components/settings/sections'
import { ScreenHeader } from '@/components/settings/parts'
import { SETTINGS_SECTIONS, closeSettings, isSettingsSection, layoutFor, showSettings } from '@/lib/nav'
import { useStore } from '@/lib/store'
import { t } from '@/lib/i18n'

/**
 * Settings on a phone (and tablet): /settings lists the sections, /settings?section=<id> is one section.
 * The desktop layout shows Settings inside the home screen (components/settings/SettingsShell.tsx), so a
 * deep link there opens that and goes home.
 */
export default function SettingsScreen() {
  const { section } = useLocalSearchParams<{ section?: string }>()
  const sec = isSettingsSection(section) ? section : undefined
  const wide = layoutFor(useWindowDimensions().width) === 'desktop'
  const insets = useSafeAreaInsets()
  const plugins = useStore((s) => s.plugins.length)
  useEffect(() => {
    if (!wide) return
    showSettings(sec)
    if (router.canGoBack()) router.dismissTo('/')
    else router.replace('/')
  }, [wide])
  if (wide) return <View className="flex-1 bg-background" />

  return (
    <View className="flex-1 bg-background" testID={sec ? `settings-screen-${sec}` : 'settings-screen'}>
      <ScreenHeader title={sec ? sectionLabel(sec) : t('Einstellungen')} onBack={closeSettings} />
      <ScrollView contentContainerClassName="gap-6 p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        {sec ? <SectionContent section={sec} /> : (
          <Card className="overflow-hidden" testID="settings-sections">
            {SETTINGS_SECTIONS.map((s, i) => {
              const meta = SECTION_META[s]
              return (
                <View key={s}>
                  {i > 0 && <View className="ml-14 h-px bg-border" />}
                  <Pressable onPress={() => showSettings(s)} className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-accent" accessibilityRole="button" accessibilityLabel={t(meta.label)} testID={`settings-nav-${s}`}>
                    <View className="h-8 w-8 items-center justify-center rounded-lg bg-muted"><Icon as={meta.icon} size={16} /></View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="text-touch font-medium">{t(meta.label)}</Text>
                      <Text className="text-xs text-muted-foreground" numberOfLines={1}>{t(meta.description)}</Text>
                    </View>
                    {s === 'plugins' && plugins > 0 && <Text className="text-sm tabular-nums text-muted-foreground">{plugins}</Text>}
                    <Icon as={ChevronRight} size={16} tone="muted-foreground" />
                  </Pressable>
                </View>
              )
            })}
          </Card>
        )}
      </ScrollView>
    </View>
  )
}
