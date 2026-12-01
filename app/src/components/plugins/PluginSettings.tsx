// Settings → Plugins: every plugin the backend offers, a switch each, and "Configure". Switching one on
// shows what it may do (its capabilities) and needs a yes; a newer version that wants more asks again.
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { ChevronRight } from 'lucide-react-native'
import type { PluginInfo } from '@shared/plugins'
import { Text } from '@/components/ui/text'
import { Icon } from '@/components/ui/icon'
import { Switch } from '@/components/ui/switch'
import { ConfirmDialog } from './PluginDetail'
import { capabilityLabel, pluginIcon, updatePlugin } from '@/lib/plugins'
import { useStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'

export const STATE_LABEL: Record<PluginInfo['state'], string> = { off: 'aus', consent: 'wartet auf Zustimmung', starting: 'startet', ok: 'läuft', setup: 'Einrichtung nötig', error: 'Fehler' }
export const STATE_COLOR: Record<PluginInfo['state'], string> = { off: 'bg-zinc-400', consent: 'bg-amber-500', starting: 'bg-indigo-500', ok: 'bg-emerald-500', setup: 'bg-amber-500', error: 'bg-red-500' }

/** The consent question for switching a plugin on (or granting what a newer version wants). */
export function consentText(p: PluginInfo) {
  const lines = p.capabilities.map((c) => `• ${capabilityLabel(c)}`)
  return `${t('{name} darf dann:', { name: p.name })}\n${lines.join('\n') || `• ${t('nichts außer seine Ansicht zeigen')}`}${p.requires.hermesPlugins.length ? `\n\n${t('Braucht in Hermes: {list}', { list: p.requires.hermesPlugins.join(', ') })}` : ''}`
}

/** Asks, then switches on with consent to exactly what the manifest requests. */
export function useConsent() {
  const [dialog, setDialog] = useState<{ p: PluginInfo } | null>(null)
  const ask = (p: PluginInfo) => setDialog({ p })
  const node = (
    <ConfirmDialog
      c={dialog ? { title: t('{name} einschalten?', { name: dialog.p.name }), details: consentText(dialog.p), confirmLabel: t('Einschalten'), external: false } : null}
      onDone={(yes) => { const p = dialog?.p; setDialog(null); if (yes && p) updatePlugin(p.id, { enabled: true, consent: p.capabilities }) }}
    />
  )
  return { ask, node }
}

export function PluginsSection() {
  const plugins = useStore((s) => s.plugins)
  const { ask, node } = useConsent()
  if (!plugins.length) return <Text className="text-sm text-muted-foreground">{t('Dieses Backend bietet keine Plugins an.')}</Text>
  return (
    <View className="gap-1" testID="plugins-section">
      <Text className="pb-1 text-xs text-muted-foreground">{t('Plugins erweitern Hermes UI um eigene Tabs. Sie laufen auf dem Backend; die App zeigt nur ihre Ansichten.')}</Text>
      {plugins.map((p) => (
        <View key={p.id} className="flex-row items-center gap-3 border-t border-border py-2.5" testID={`plugin-row-${p.id}`}>
          <Pressable onPress={() => router.push(`/plugins/${p.id}`)} className="min-w-0 flex-1 flex-row items-center gap-3" accessibilityRole="button" accessibilityLabel={`${p.name} ${t('Einstellungen')}`}>
            <View className="h-8 w-8 items-center justify-center rounded-lg bg-muted"><Icon as={pluginIcon(p.icon)} size={16} /></View>
            <View className="min-w-0 flex-1">
              <View className="flex-row items-center gap-1.5">
                <Text className="text-sm font-medium">{p.name}</Text>
                <View className={cn('h-1.5 w-1.5 rounded-full', STATE_COLOR[p.state])} />
                <Text className="text-xs text-muted-foreground">{t(STATE_LABEL[p.state])}</Text>
              </View>
              <Text className="text-xs text-muted-foreground" numberOfLines={2}>{p.message && p.state !== 'ok' ? p.message : p.description}</Text>
            </View>
            <Icon as={ChevronRight} size={16} tone="muted-foreground" />
          </Pressable>
          <Switch
            value={p.enabled}
            onValueChange={(on) => { if (!on) updatePlugin(p.id, { enabled: false }); else ask(p) }}
            accessibilityLabel={`${p.name} ${p.enabled ? t('ausschalten') : t('einschalten')}`}
          />
        </View>
      ))}
      {node}
    </View>
  )
}
