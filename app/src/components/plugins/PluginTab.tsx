// A plugin's home tab: its board view (GenericBoard) with the tab's buttons and a notice above it
// (e.g. "the companion plugin is missing in Hermes": a setup hint, never an empty or crashed tab).
// Waiting for consent, failed to start or switched off elsewhere: says so, with the way to Settings.
import { useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { router } from 'expo-router'
import { AlertTriangle, Puzzle, RefreshCw } from 'lucide-react-native'
import { parsePluginTab, type BoardView, type ButtonDef } from '@shared/plugins'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { GenericBoard } from './GenericBoard'
import { ConfirmDialog, NoticeBox } from './PluginDetail'
import { boardPath, movePluginItem, runPluginAction, usePluginView } from '@/lib/plugins'
import { showPluginItem, useNav, type Layout } from '@/lib/nav'
import { setTab, useStore, type Tab } from '@/lib/store'
import { relTime, t } from '@/lib/i18n'

function Empty({ icon, title, text, children }: { icon: typeof Puzzle; title: string; text?: string | null; children?: React.ReactNode }) {
  return (
    <View className="flex-1 items-center justify-center gap-3 p-8" testID="plugin-tab-state">
      <Icon as={icon} size={32} tone="muted-foreground" />
      <Text className="text-center text-lg font-semibold">{title}</Text>
      {!!text && <Text className="max-w-md text-center text-sm text-muted-foreground">{text}</Text>}
      {children}
    </View>
  )
}

function Board({ plugin, tab, layout }: { plugin: string; tab: string; layout: Layout }) {
  const { view, error, loading, reload } = usePluginView<BoardView>(plugin, boardPath(plugin, tab))
  const pane = useNav((n) => n.pane)
  const openItem = pane.kind === 'plugin' && pane.plugin === plugin ? pane.item : null
  const [busy, setBusy] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ title: string; text?: string; details?: string; confirmLabel: string; external: boolean; resolve: (y: boolean) => void } | null>(null)
  const run = async (b: ButtonDef) => {
    setBusy(b.action)
    await runPluginAction({ plugin, tab }, b, {}, (c) => new Promise((resolve) => setDialog({ ...c, resolve })))
    setBusy(null)
    reload()
  }
  if (!view) {
    if (loading) return <View className="flex-1 items-center justify-center"><ActivityIndicator /></View>
    return (
      <Empty icon={AlertTriangle} title={t('Plugin antwortet nicht')} text={error}>
        <Button variant="outline" onPress={reload}><Text>{t('Erneut versuchen')}</Text></Button>
      </Empty>
    )
  }
  const bar = !!view.actions?.length || !!view.updatedAt || !!error
  return (
    <View className="flex-1" testID="plugin-tab">
      {bar && (
        <View className="flex-row flex-wrap items-center gap-2 px-3 pt-3">
          {view.actions?.map((b) => (
            <Button key={b.action} variant={b.style === 'primary' ? 'default' : 'outline'} size="sm" disabled={b.disabled || !!busy} onPress={() => run(b)} testID={`plugin-tab-action-${b.action}`}>
              {busy === b.action ? <ActivityIndicator size="small" /> : <Icon as={RefreshCw} size={14} />}
              <Text>{b.label}</Text>
            </Button>
          ))}
          {!!view.updatedAt && <Text className="text-xs text-muted-foreground">{t('Stand')}: {relTime(view.updatedAt)}</Text>}
          {!!error && <Text className="text-xs text-destructive" numberOfLines={1}>{error}</Text>}
        </View>
      )}
      {view.notice && <View className="px-3 pt-3"><NoticeBox notice={view.notice} busy={busy} onRun={run} /></View>}
      <GenericBoard plugin={plugin} view={view} layout={layout} openItem={openItem} onOpen={(id) => showPluginItem(plugin, id)} onMove={async (id, to) => { if (await movePluginItem(plugin, id, to)) reload() }} />
      <ConfirmDialog c={dialog} onDone={(yes) => { dialog?.resolve(yes); setDialog(null) }} />
    </View>
  )
}

export function PluginTab({ tabId, layout }: { tabId: Tab; layout: Layout }) {
  const ref = parsePluginTab(tabId)
  const info = useStore((s) => (ref ? s.plugins.find((p) => p.id === ref.plugin) : undefined))
  if (!ref || !info || !info.enabled) {
    return (
      <Empty icon={Puzzle} title={t('Plugin nicht verfügbar')} text={t('Es ist ausgeschaltet oder das Backend kennt es nicht (mehr).')}>
        <Button variant="outline" onPress={() => setTab('board')}><Text>{t('Zum Board')}</Text></Button>
      </Empty>
    )
  }
  if (info.state === 'consent') {
    return (
      <Empty icon={Puzzle} title={t('{name} braucht deine Zustimmung', { name: info.name })} text={t('Die neue Version möchte mehr dürfen. Bestätige das in den Einstellungen unter Plugins.')}>
        <Button onPress={() => router.push(`/plugins/${info.id}`)}><Text>{t('Einstellungen öffnen')}</Text></Button>
      </Empty>
    )
  }
  if (info.state === 'error') {
    return (
      <Empty icon={AlertTriangle} title={t('{name} läuft nicht', { name: info.name })} text={info.message}>
        <Button variant="outline" onPress={() => router.push(`/plugins/${info.id}`)}><Text>{t('Einstellungen öffnen')}</Text></Button>
      </Empty>
    )
  }
  return <Board plugin={ref.plugin} tab={ref.tab} layout={layout} />
}
