// "New version available": the backend serves a newer UI build than the one running in this tab (plain
// web served by the backend only; never in the desktop app or a native app, see lib/ui-build.web.ts).
// Stays until reloaded or dismissed (once per build). Bottom right on wide screens (toasts are bottom
// left), above the tab bar and the new-chat button on a phone.
import { View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { RefreshCw } from 'lucide-react-native'
import { useColorScheme } from 'nativewind'
import { Notice } from '@/components/ui/notice'
import { Button } from '@/components/ui/button'
import { Text } from '@/components/ui/text'
import { confirm } from '@/lib/confirm'
import { t } from '@/lib/i18n'
import { dismissNewBuild, reloadForBuild, useStore } from '@/lib/store'
import { unsentState } from '@/lib/unsent'
import { shadow } from '@/lib/shadow'
import { TOAST } from './Toast'

async function reload() {
  // Keyed composer text survives the reload; attachments, voice notes and recordings would not.
  if (unsentState() === 'lost' && !(await confirm(t('Jetzt neu laden?'), t('Anhänge, Sprachnachrichten und Aufnahmen, die noch nicht gesendet sind, gehen dabei verloren.'), t('Neu laden')))) return
  reloadForBuild()
}

export function NewVersionHint() {
  const build = useStore((s) => s.newBuild)
  const insets = useSafeAreaInsets()
  const wide = useWindowDimensions().width >= 700
  const { colorScheme } = useColorScheme()
  if (!build) return null
  return (
    <View
      pointerEvents="box-none"
      style={wide
        ? { position: 'absolute', right: 16, bottom: 16, width: TOAST.width, maxWidth: '90%' }
        : { position: 'absolute', left: 12, right: 12, bottom: insets.bottom + 140 }}
    >
      {/* An opaque card under the tinted notice: it floats over the board. */}
      <View className="rounded-xl bg-popover" style={shadow('md', colorScheme === 'dark')}>
        <Notice tone="info" icon={RefreshCw} title={t('Neue Version verfügbar')} testID="new-version-hint">
          <Text className="text-xs leading-4 text-muted-foreground">{t('Das Backend liefert eine neuere Oberfläche. Ungesendeter Text bleibt beim Neuladen erhalten.')}</Text>
          <View className="flex-row gap-2">
            <Button size="sm" onPress={reload} testID="new-version-reload"><Text>{t('Neu laden')}</Text></Button>
            <Button size="sm" variant="ghost" onPress={dismissNewBuild} testID="new-version-later"><Text>{t('Später')}</Text></Button>
          </View>
        </Notice>
      </View>
    </View>
  )
}
