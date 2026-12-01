// Settings → Plugins: every plugin the backend offers, one row each with its state, version and where it
// comes from (bundled / installed), a switch, a gear for its settings and a menu (settings, reload, logs,
// remove). "Install plugin" adds one from a ZIP or a URL (InstallDialog). Switching one on shows what it
// may do (its capabilities) and needs a yes.
import { useRef, useState, type ComponentRef } from 'react'
import { Pressable, View } from 'react-native'
import { Download, Ellipsis, Settings2 } from 'lucide-react-native'
import type { PluginInfo } from '@shared/plugins'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { EmptyBox } from '@/components/ui/empty'
import { Sheet } from '@/components/Sheet'
import { STATE_COLOR, STATE_LABEL, useConsent } from '@/components/plugins/PluginSettings'
import { pluginIcon, reloadPlugin, removePlugin, updatePlugin } from '@/lib/plugins'
import { openMenu } from '@/lib/menu'
import { confirm } from '@/lib/confirm'
import { showPluginSettings } from '@/lib/nav'
import { useStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'
import { SettingsGroup } from './parts'
import { InstallDialog } from './InstallDialog'
import { LogsDialog } from './LogsDialog'

/** The status of a plugin as a dot and a word. */
export function PluginState({ p }: { p: PluginInfo }) {
  return (
    <View className="flex-row items-center gap-1.5" testID={`plugin-state-${p.id}`}>
      <View className={cn('h-1.5 w-1.5 rounded-full', STATE_COLOR[p.state])} />
      <Text className="text-xs text-muted-foreground">{t(STATE_LABEL[p.state])}</Text>
    </View>
  )
}

export function SourceBadge({ p }: { p: PluginInfo }) {
  return <Badge variant={p.source === 'installed' ? 'info' : 'muted'} size="sm"><Text>{p.source === 'installed' ? t('installiert') : t('gebündelt')}</Text></Badge>
}

/** Remove (installed plugins only), after a confirmation that says what goes with it. */
export async function askRemove(p: PluginInfo) {
  if (!(await confirm(t('{name} entfernen?', { name: p.name }), t('Code, Einstellungen, Schlüssel und Daten des Plugins werden vom Backend gelöscht.'), t('Entfernen')))) return false
  return removePlugin(p.id)
}

type Action = 'settings' | 'reload' | 'logs' | 'remove'
function actions(p: PluginInfo): { id: Action; text: string; destructive?: boolean }[] {
  return [
    { id: 'settings', text: t('Einstellungen') },
    { id: 'reload', text: t('Neu laden') },
    { id: 'logs', text: p.state === 'error' ? t('Fehler und Logs anzeigen') : t('Logs anzeigen') },
    ...(p.source === 'installed' ? [{ id: 'remove' as const, text: t('Entfernen …'), destructive: true }] : []),
  ]
}

function PluginRow({ p, onAction, onToggle }: { p: PluginInfo; onAction: (a: Action) => void; onToggle: (on: boolean) => void }) {
  const more = useRef<ComponentRef<typeof View>>(null)
  const [sheet, setSheet] = useState(false)
  const openMore = () => {
    if (!D) { setSheet(true); return }
    more.current?.measureInWindow((x, y, w, h) => {
      const items = actions(p)
      openMenu([...items.slice(0, 3), ...(items.length > 3 ? ['-' as const, items[3]] : [])], { x: x + w, y: y + h + 4, align: 'right' }, (id) => onAction(id as Action))
    })
  }
  const note = p.message && p.state !== 'ok' ? p.message : p.description
  return (
    <View className={cn('flex-row items-center gap-3 px-4', D ? 'py-3' : 'py-3.5')} testID={`plugin-row-${p.id}`}>
      <Pressable onPress={() => onAction('settings')} className="min-w-0 flex-1 flex-row items-start gap-3" accessibilityRole="button" accessibilityLabel={`${p.name} ${t('Einstellungen')}`} {...({ dataSet: { tip: 'off' } } as object)}>
        <View className="h-9 w-9 items-center justify-center rounded-lg border border-border bg-muted"><Icon as={pluginIcon(p.icon)} size={18} /></View>
        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
            <Text className={cn('font-medium', D ? 'text-dense' : 'text-touch')}>{p.name}</Text>
            <Text className="text-meta tabular-nums text-muted-foreground">v{p.version}</Text>
            <SourceBadge p={p} />
            <PluginState p={p} />
          </View>
          {!!note && <Text className={cn('text-xs', p.state === 'error' ? 'text-destructive' : 'text-muted-foreground')} numberOfLines={2}>{note}</Text>}
        </View>
      </Pressable>
      <Switch value={p.enabled} onValueChange={onToggle} accessibilityLabel={`${p.name} ${p.enabled ? t('ausschalten') : t('einschalten')}`} testID={`plugin-toggle-${p.id}`} />
      <View className="flex-row items-center">
        <Button variant="ghost" size="icon-sm" onPress={() => onAction('settings')} accessibilityLabel={t('Einstellungen von {name}', { name: p.name })} testID={`plugin-gear-${p.id}`}><Icon as={Settings2} size={16} /></Button>
        <View ref={more} collapsable={false}>
          <Button variant="ghost" size="icon-sm" onPress={openMore} accessibilityLabel={t('Mehr zu {name}', { name: p.name })} testID={`plugin-more-${p.id}`}><Icon as={Ellipsis} size={16} /></Button>
        </View>
      </View>
      {!D && (
        <Sheet open={sheet} onClose={() => setSheet(false)}>
          <Text className="px-1 pb-2 text-sm font-semibold">{p.name}</Text>
          {actions(p).map((a) => (
            <Pressable key={a.id} onPress={() => { setSheet(false); onAction(a.id) }} className="min-h-12 justify-center rounded-lg px-1 active:bg-accent" accessibilityRole="button">
              <Text className={cn('text-touch', a.destructive && 'text-destructive')}>{a.text}</Text>
            </Pressable>
          ))}
        </Sheet>
      )}
    </View>
  )
}

export function PluginsSection() {
  const plugins = useStore((s) => s.plugins)
  const { ask, node } = useConsent()
  const [install, setInstall] = useState(false)
  const [logs, setLogs] = useState<PluginInfo | null>(null)
  const onAction = (p: PluginInfo, a: Action) => {
    if (a === 'settings') showPluginSettings(p.id)
    else if (a === 'reload') reloadPlugin(p.id)
    else if (a === 'logs') setLogs(p)
    else if (a === 'remove') askRemove(p)
  }
  const installed = plugins.filter((p) => p.source === 'installed')
  const bundled = plugins.filter((p) => p.source !== 'installed')
  const rows = (list: PluginInfo[]) => list.map((p) => (
    <PluginRow key={p.id} p={p} onAction={(a) => onAction(p, a)} onToggle={(on) => { if (!on) updatePlugin(p.id, { enabled: false }); else ask(p) }} />
  ))
  return (
    <View className="gap-6" testID="plugins-section">
      <View className={cn('gap-3', D && 'flex-row items-center')}>
        <Text className="flex-1 text-sm text-muted-foreground">{t('Plugins erweitern Hermes UI um eigene Tabs. Sie laufen auf dem Backend, mit dessen Rechten; die App zeigt nur ihre Ansichten.')}</Text>
        <Button onPress={() => setInstall(true)} testID="plugin-install-open" size={D ? 'sm' : 'default'}>
          <Icon as={Download} size={14} tone="primary-foreground" /><Text>{t('Plugin installieren')}</Text>
        </Button>
      </View>
      {!plugins.length && <EmptyBox>{t('Dieses Backend bietet noch keine Plugins an. Installiere eines aus einer ZIP-Datei oder von einer URL.')}</EmptyBox>}
      {installed.length > 0 && <SettingsGroup title={t('Installiert')} testID="plugins-installed">{rows(installed)}</SettingsGroup>}
      {bundled.length > 0 && <SettingsGroup title={t('Gebündelt')} description={t('Kommen mit dem Backend; lassen sich aus-, aber nicht entfernen.')} testID="plugins-bundled">{rows(bundled)}</SettingsGroup>}
      {install && <InstallDialog onClose={() => setInstall(false)} onEnable={ask} />}
      <LogsDialog plugin={logs} onClose={() => setLogs(null)} />
      {node}
    </View>
  )
}
