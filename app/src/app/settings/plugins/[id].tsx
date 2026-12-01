import { useEffect } from 'react'
import { ScrollView, View, useWindowDimensions } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { PluginSettingsPage } from '@/components/settings/PluginSettingsPage'
import { ScreenHeader } from '@/components/settings/parts'
import { closeSettings, layoutFor, showSettings } from '@/lib/nav'
import { useStore } from '@/lib/store'
import { t } from '@/lib/i18n'

/** One plugin's settings on a phone (/settings/plugins/<id>); the desktop opens it inside Settings → Plugins. */
export default function PluginSettingsScreen() {
  const { id: raw } = useLocalSearchParams<{ id: string }>()
  const id = decodeURIComponent(String(raw))
  const name = useStore((s) => s.plugins.find((p) => p.id === id)?.name)
  const wide = layoutFor(useWindowDimensions().width) === 'desktop'
  const insets = useSafeAreaInsets()
  useEffect(() => {
    if (!wide) return
    showSettings('plugins', id)
    if (router.canGoBack()) router.dismissTo('/')
    else router.replace('/')
  }, [wide])
  if (wide) return <View className="flex-1 bg-background" />
  return (
    <View className="flex-1 bg-background" testID="plugin-settings-screen">
      <ScreenHeader title={name || t('Plugin')} onBack={closeSettings} />
      <ScrollView contentContainerClassName="p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        <PluginSettingsPage id={id} />
      </ScrollView>
    </View>
  )
}
