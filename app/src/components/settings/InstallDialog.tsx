// Install a plugin: a ZIP (file dialog or drag & drop on the desktop) or a URL (an https ZIP, a GitHub
// repository, release or tag). The backend unpacks and checks it first, nothing runs; the confirmation
// shows name, version, source and what the plugin asks for, with the warning that plugins run with the
// backend's rights. Installed plugins start switched off.
import { useRef, useState, type ComponentRef } from 'react'
import { Modal, Platform, Pressable, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check, FileArchive, Info, Link2, ShieldAlert, TriangleAlert } from 'lucide-react-native'
import type { PluginInfo, PluginStaged } from '@shared/plugins'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Spinner } from '@/components/ui/spinner'
import { Notice } from '@/components/ui/notice'
import { DIALOG, DialogHeader, OVERLAY } from '@/components/ui/dialog'
import { capabilityLabel, confirmPluginInstall, fileToUpload, pluginIcon, stagePlugin } from '@/lib/plugins'
import { useLayer } from '@/lib/nav'
import { useStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { shadow } from '@/lib/shadow'
import { isWebDesktop as D, pickFile, useFileDrop, useKeydown } from '@/lib/web-input'

type Way = 'zip' | 'url'
const canPick = Platform.OS === 'web'
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View className="flex-row gap-3">
      <Text className="w-24 shrink-0 text-xs text-muted-foreground">{label}</Text>
      <View className="min-w-0 flex-1">{typeof children === 'string' ? <Text selectable className="text-xs" numberOfLines={3}>{children}</Text> : children}</View>
    </View>
  )
}

/** The checked package: what it is, where it comes from, what it may do. */
function StagedSummary({ s }: { s: PluginStaged }) {
  return (
    <View className="gap-4" testID="plugin-install-confirm">
      <View className="flex-row items-start gap-3">
        <View className="h-10 w-10 items-center justify-center rounded-lg border border-border bg-muted"><Icon as={pluginIcon(s.icon)} size={20} /></View>
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-baseline gap-2">
            <Text className="text-base font-semibold">{s.name}</Text>
            <Text className="text-xs tabular-nums text-muted-foreground">v{s.version}</Text>
          </View>
          {!!s.description && <Text className="text-sm text-muted-foreground" numberOfLines={3}>{s.description}</Text>}
        </View>
      </View>
      <View className="gap-1.5 rounded-lg border border-border bg-muted/40 p-3">
        <Fact label={t('Quelle')}>{s.source.kind === 'zip' ? s.source.name : s.source.url}</Fact>
        {s.source.kind === 'url' && s.source.resolved !== s.source.url && <Fact label={t('Geladen von')}>{s.source.resolved}</Fact>}
        <Fact label="ID">{s.id}</Fact>
        <Fact label={t('Paket')}>{`${kb(s.size)} · ${t('{n} Dateien', { n: s.files })}`}</Fact>
        {s.tabs.length > 0 && <Fact label={t('Tabs')}>{s.tabs.map((x) => x.label).join(', ')}</Fact>}
      </View>
      <View className="gap-1.5">
        <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('Fordert an')}</Text>
        {s.capabilities.length === 0 && <Text className="text-sm text-muted-foreground">{t('nichts außer seine Ansicht zeigen')}</Text>}
        {s.capabilities.map((c) => (
          <View key={c} className="flex-row items-center gap-2">
            <Icon as={Check} size={14} tone="muted-foreground" />
            <Text className="flex-1 text-sm">{capabilityLabel(c, s.oauth)}</Text>
            <Text className="font-mono text-meta text-muted-foreground">{c}</Text>
          </View>
        ))}
        {s.requires.hermesPlugins.length > 0 && <Text className="text-xs text-muted-foreground">{t('Braucht in Hermes: {list}', { list: s.requires.hermesPlugins.join(', ') })}</Text>}
      </View>
      {s.existing && (
        <Notice tone="info" icon={Info} title={t('Update: ersetzt die installierte Version {v}', { v: s.existing.version })} testID="plugin-install-update">
          <Text className="text-xs text-muted-foreground">{s.existing.enabled ? t('Bleibt eingeschaltet; fordert die neue Version mehr an, fragt die App erneut.') : t('Bleibt ausgeschaltet.')}</Text>
        </Notice>
      )}
      <Notice tone="warning" icon={ShieldAlert} title={t('Plugins laufen mit den Rechten des Backends')} testID="plugin-install-warning">
        <Text className="text-xs text-warning-foreground">{t('Ein Plugin ist Code, der auf deinem Backend ausgeführt wird. Die Rechte oben steuern, was es über Hermes UI darf, sind aber kein Sandkasten. Installiere nur Plugins aus Quellen, denen du vertraust.')}</Text>
      </Notice>
    </View>
  )
}

export function InstallDialog({ onClose, onEnable }: { onClose: () => void; onEnable?: (p: PluginInfo) => void }) {
  useLayer(true)
  const insets = useSafeAreaInsets()
  const demo = useStore((s) => s.demo)
  const [way, setWay] = useState<Way>(canPick ? 'zip' : 'url')
  const [url, setUrl] = useState('')
  const [file, setFile] = useState<{ name: string; data: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [staged, setStaged] = useState<PluginStaged | null>(null)
  const [done, setDone] = useState<PluginInfo | null>(null)
  const drop = useRef<ComponentRef<typeof View>>(null)
  useKeydown((e) => { if (e.key === 'Escape' && !busy) { e.preventDefault(); onClose() } })

  const take = async (f: File | null) => {
    if (!f) return
    setError(null)
    const r = await fileToUpload(f)
    if ('error' in r) { setFile(null); setError(r.error); return }
    setFile(r)
  }
  const dragging = useFileDrop(drop, (f) => { setWay('zip'); take(f) })
  const validUrl = /^https:\/\/\S+$/i.test(url.trim())
  const ready = way === 'zip' ? !!file : validUrl

  const check = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try { setStaged(await stagePlugin(way === 'zip' ? { file: file! } : { url: url.trim() })) } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  const install = async () => {
    if (!staged) return
    setBusy(true)
    setError(null)
    try { setDone(await confirmPluginInstall(staged.token, !!staged.existing)) } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }

  const title = done ? t('{name} ist installiert', { name: done.name }) : staged ? (staged.existing ? t('Plugin aktualisieren?') : t('Plugin installieren?')) : t('Plugin installieren')
  const subtitle = done ? undefined : staged ? t('Prüfe, was das Plugin anfordert, bevor du es installierst.') : t('Aus einer ZIP-Datei oder von einer URL. Das Backend prüft das Paket, bevor etwas ausgeführt wird.')
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <View className="flex-1 items-center justify-center p-4" style={{ paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }}>
        <Pressable className={OVERLAY} onPress={busy ? undefined : onClose} accessibilityRole="none" />
        <View className={cn(DIALOG, 'max-h-full w-dialog max-w-full')} style={shadow('lg')} testID="plugin-install-dialog" accessibilityRole="alert">
          <DialogHeader title={title} subtitle={subtitle} onClose={onClose} closeTestID="plugin-install-close" />
          <ScrollView className="shrink" contentContainerClassName="gap-4 p-4" keyboardShouldPersistTaps="handled">
            {done ? (
              <View className="gap-3" testID="plugin-install-done">
                <Text className="text-sm">{t('Neu installierte Plugins sind ausgeschaltet. Schalte es ein, wenn du ihm die angeforderten Rechte geben willst.')}</Text>
                {demo && <Text className="text-xs text-muted-foreground">{t('Demo: die Installation ist simuliert.')}</Text>}
              </View>
            ) : staged ? <StagedSummary s={staged} /> : (
              <>
                <Segmented
                  value={way}
                  onChange={(v) => { setWay(v); setError(null) }}
                  options={[{ id: 'zip', label: t('ZIP-Datei'), testID: 'plugin-install-way-zip' }, { id: 'url', label: t('Von URL'), testID: 'plugin-install-way-url' }]}
                />
                {way === 'zip' ? (
                  canPick ? (
                    <View ref={drop} collapsable={false}>
                      <Pressable
                        onPress={async () => take(await pickFile('.zip,application/zip'))}
                        className={cn('items-center gap-2 rounded-xl border border-dashed px-4 py-8 web:transition-colors', dragging ? 'border-primary bg-primary/5' : 'border-border web:hover:bg-muted/40')}
                        accessibilityRole="button"
                        accessibilityLabel={t('ZIP-Datei wählen')}
                        testID="plugin-install-drop"
                      >
                        <Icon as={FileArchive} size={22} tone={file ? 'primary' : 'muted-foreground'} />
                        {file
                          ? <Text className="text-sm font-medium" testID="plugin-install-file">{file.name}</Text>
                          : <Text className="text-center text-sm">{D ? t('ZIP hierher ziehen oder klicken, um eine Datei zu wählen') : t('ZIP-Datei wählen')}</Text>}
                        <Text className="text-center text-xs text-muted-foreground">{file ? t('Andere Datei wählen') : t('Ein Ordner mit plugin.json und server.mjs, gepackt als .zip, höchstens 10 MB')}</Text>
                      </Pressable>
                    </View>
                  ) : <Text className="text-sm text-muted-foreground">{t('Auf diesem Gerät geht nur die Installation von einer URL.')}</Text>
                ) : (
                  <View className="gap-2">
                    <View className="flex-row items-center gap-2">
                      <Icon as={Link2} size={16} tone="muted-foreground" />
                      <Input
                        className="flex-1"
                        value={url}
                        onChangeText={(v) => { setUrl(v); setError(null) }}
                        onSubmitEditing={check}
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="url"
                        placeholder="https://github.com/owner/repo"
                        accessibilityLabel={t('URL des Plugins')}
                        testID="plugin-install-url"
                      />
                    </View>
                    <Text className="text-xs text-muted-foreground">{t('Eine https-Adresse einer .zip-Datei, eines GitHub-Repositorys oder eines GitHub-Releases (lädt dessen .zip oder den Quellcode).')}</Text>
                    {!!url.trim() && !validUrl && <Text className="text-xs text-destructive">{t('Nur https-Adressen')}</Text>}
                  </View>
                )}
              </>
            )}
            {!!error && <Notice tone="danger" icon={TriangleAlert} title={error} testID="plugin-install-error" />}
          </ScrollView>
          <View className="flex-row items-center justify-end gap-2 border-t border-border px-4 py-3">
            {done ? (
              <>
                <Button variant="outline" onPress={onClose} testID="plugin-install-finish"><Text>{t('Fertig')}</Text></Button>
                {onEnable && <Button onPress={() => { onClose(); onEnable(done) }} testID="plugin-install-enable"><Text>{t('Einschalten …')}</Text></Button>}
              </>
            ) : (
              <>
                {busy && <Spinner />}
                <Button variant="outline" onPress={staged ? () => { setStaged(null); setError(null) } : onClose} disabled={busy} testID="plugin-install-back">
                  <Text>{staged ? t('Zurück') : t('Abbrechen')}</Text>
                </Button>
                {staged
                  ? <Button onPress={install} disabled={busy} testID="plugin-install-ok"><Text>{staged.existing ? t('Aktualisieren') : t('Installieren')}</Text></Button>
                  : <Button onPress={check} disabled={!ready || busy} testID="plugin-install-check"><Text>{t('Prüfen')}</Text></Button>}
              </>
            )}
          </View>
        </View>
      </View>
    </Modal>
  )
}
