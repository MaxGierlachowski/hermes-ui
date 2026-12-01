// A plugin's last log lines and errors (GET /api/plugins/:id/logs), newest at the bottom.
import { useEffect, useState } from 'react'
import { Modal, Pressable, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { PluginInfo, PluginLogEntry } from '@shared/plugins'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { EmptyBox } from '@/components/ui/empty'
import { DIALOG, DialogHeader, OVERLAY } from '@/components/ui/dialog'
import { pluginLogs } from '@/lib/plugins'
import { useLayer } from '@/lib/nav'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { shadow } from '@/lib/shadow'
import { useKeydown } from '@/lib/web-input'

const LEVEL: Record<PluginLogEntry['level'], string> = { info: 'text-muted-foreground', warn: 'text-warning-foreground', error: 'text-destructive' }
const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function LogLines({ plugin }: { plugin: PluginInfo }) {
  const [logs, setLogs] = useState<PluginLogEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = () => pluginLogs(plugin.id).then(setLogs, (e) => setError(e instanceof Error ? e.message : String(e)))
  useEffect(() => { load() }, [plugin.id, plugin.state])
  if (error) return <Text className="text-sm text-destructive">{error}</Text>
  if (!logs) return <Spinner />
  if (!logs.length) return <EmptyBox>{t('Noch keine Einträge.')}</EmptyBox>
  return (
    <View className="gap-1 rounded-lg border border-border bg-muted/40 p-3" testID="plugin-logs">
      {logs.map((l, i) => (
        <View key={i} className="flex-row gap-2">
          <Text className="font-mono text-meta tabular-nums text-muted-foreground">{time(l.at)}</Text>
          <Text selectable className={cn('flex-1 font-mono text-meta', LEVEL[l.level])}>{l.message}</Text>
        </View>
      ))}
    </View>
  )
}

export function LogsDialog({ plugin, onClose }: { plugin: PluginInfo | null; onClose: () => void }) {
  useLayer(!!plugin)
  useKeydown((e) => { if (plugin && e.key === 'Escape') { e.preventDefault(); onClose() } })
  const insets = useSafeAreaInsets()
  if (!plugin) return null
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <View className="flex-1 items-center justify-center p-4" style={{ paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }}>
        <Pressable className={OVERLAY} onPress={onClose} accessibilityRole="none" />
        <View className={cn(DIALOG, 'max-h-full w-dialog-lg max-w-full')} style={shadow('lg')} testID="plugin-logs-dialog">
          <DialogHeader title={t('Logs von {name}', { name: plugin.name })} subtitle={plugin.message && plugin.state !== 'ok' ? plugin.message : t('Die letzten 200 Einträge, neueste unten.')} onClose={onClose} />
          <ScrollView className="shrink" contentContainerClassName="p-4"><LogLines plugin={plugin} /></ScrollView>
          <View className="flex-row justify-end border-t border-border px-4 py-3"><Button variant="outline" onPress={onClose}><Text>{t('Schließen')}</Text></Button></View>
        </View>
      </View>
    </Modal>
  )
}
