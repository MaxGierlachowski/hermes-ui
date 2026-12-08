// Settings' sections, the same on every layout: the desktop shows one at a time next to the section list
// (SettingsShell), a phone one per screen (app/settings/index.tsx). Plugins: PluginsSection.tsx.
import { useEffect, useState } from 'react'
import { Platform, View } from 'react-native'
import { router } from 'expo-router'
import { useColorScheme } from 'nativewind'
import AsyncStorage from '@react-native-async-storage/async-storage'
import Constants from 'expo-constants'
import { Bell, Blocks, Bot, FolderKanban, Info, LayoutGrid, Palette, Smartphone, Tag, type LucideIcon } from 'lucide-react-native'
import type { Device } from '@shared/types'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Segmented } from '@/components/ui/segmented'
import { Kbd } from '@/components/ui/kbd'
import { PermissionNotice } from '@/components/PermissionNotice'
import { api, getBackend, libraryInfo, type ConnectionPath } from '@/lib/connection'
import { registerRemotePush, setupNotifications, testNotification } from '@/lib/notify'
import { keepAliveMode, setKeepAliveMode, type KeepAliveMode } from '@/lib/keepalive'
import { exitDemo, setPrefs, unpair, useStore } from '@/lib/store'
import { applyTheme } from '@/lib/theme-mode'
import { confirm } from '@/lib/confirm'
import { automationPush, loadAutomationPush, saveAutomationPush, type AutomationPush } from '@/lib/push-settings'
import { installState, onInstallChange, promptInstall, webPushEndpoint, type InstallState } from '@/lib/pwa'
import { isDesktop } from '@/lib/desktop'
import type { SettingsSection } from '@/lib/nav'
import { relTime, t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'
import { InfoRow, SectionHead, SettingRow, SettingsGroup } from './parts'
import { PluginsSection } from './PluginsSection'
import { ProjectsSection } from './ProjectsSection'
import { BereicheSection } from './BereicheSection'
import { LabelsSection } from './LabelsSection'

export const SECTION_META: Record<SettingsSection, { label: string; description: string; icon: LucideIcon }> = {
  general: { label: 'Allgemein', description: 'Darstellung dieser App', icon: Palette },
  bereiche: { label: 'Bereiche', description: 'Lebensbereiche: welche Agenten zusammen arbeiten', icon: FolderKanban },
  projects: { label: 'Agenten', description: 'Hermes-Profile: eigene Persönlichkeit, Erinnerung und Chats', icon: Bot },
  labels: { label: 'Labels', description: 'Labels der Chats im aktiven Bereich', icon: Tag },
  board: { label: 'Board', description: 'Welche Chats das Board zeigt', icon: LayoutGrid },
  notifications: { label: 'Benachrichtigungen', description: 'Was auf diesem Gerät meldet', icon: Bell },
  connection: { label: 'Verbindung & Geräte', description: 'Backend, Verbindungsweg und gekoppelte Geräte', icon: Smartphone },
  plugins: { label: 'Plugins', description: 'Erweiterungen, die auf dem Backend laufen', icon: Blocks },
  about: { label: 'Über', description: 'Version, Lizenz und Tastenkürzel', icon: Info },
}
export const sectionLabel = (s: SettingsSection) => t(SECTION_META[s].label)

type Theme = 'system' | 'light' | 'dark'

function GeneralSection() {
  const { colorScheme } = useColorScheme()
  const [theme, setTheme] = useState<Theme>('system')
  useEffect(() => { AsyncStorage.getItem('hk_theme').then((v) => v && setTheme(v as Theme)) }, [])
  return (
    <SettingsGroup title={t('Darstellung')}>
      <SettingRow label={t('Erscheinungsbild')} description={theme === 'system' ? t('Folgt dem System (gerade {mode})', { mode: colorScheme === 'dark' ? t('Dunkel') : t('Hell') }) : undefined} stack testID="setting-theme">
        <Segmented
          fit
          value={theme}
          options={[{ id: 'system', label: t('System') }, { id: 'light', label: t('Hell') }, { id: 'dark', label: t('Dunkel') }]}
          onChange={(v) => { setTheme(v); applyTheme(v); AsyncStorage.setItem('hk_theme', v) }}
        />
      </SettingRow>
      <InstallRow />
    </SettingsGroup>
  )
}

/** Web: install the app (Chrome, Edge, Android: the browser's prompt; Safari: by hand). */
function InstallRow() {
  const [state, setState] = useState<InstallState>(installState)
  useEffect(() => onInstallChange(() => setState(installState())), [])
  if (state === 'none') return null
  return (
    <SettingRow
      label={t('App installieren')}
      testID="setting-install"
      description={state === 'installed' ? t('Läuft als installierte App.') : state === 'prompt' ? t('Eigenes Fenster, Symbol auf dem Home-Bildschirm oder im Dock, Push bei geschlossenem Browser.') : t('In Safari: Teilen → Zum Home-Bildschirm (iPhone, iPad) oder Ablage → Zum Dock hinzufügen (Mac).')}
    >
      {state === 'prompt' && <Button variant="outline" size="sm" onPress={() => promptInstall()}><Text>{t('Installieren')}</Text></Button>}
    </SettingRow>
  )
}

const DAYS = [0, 1, 3, 7, 30]
function BoardSection() {
  const days = useStore((s) => s.days)
  const system = useStore((s) => s.system)
  return (
    <SettingsGroup title={t('Board')}>
      <SettingRow label={t('Zeitraum')} description={t('Chats, die länger nicht aktiv waren, blendet das Board aus.')} stack testID="setting-days">
        <Segmented fit value={String(days)} options={DAYS.map((d) => ({ id: String(d), label: d === 0 ? t('Alle') : d === 1 ? t('1 Tag') : t('{n} Tage', { n: d }) }))} onChange={(v) => setPrefs({ days: Number(v) })} />
      </SettingRow>
      <SettingRow label={t('Cron- und System-Chats zeigen')} description={t('Geplante Läufe und interne Chats von Hermes')}>
        <Switch value={system} onValueChange={(v) => setPrefs({ system: v })} accessibilityLabel={t('Cron- und System-Chats zeigen')} testID="setting-system" />
      </SettingRow>
    </SettingsGroup>
  )
}

// Which automation entries become a notification on this device (and, with FCM, a push of the backend).
const AUTOMATION_SWITCHES: { key: keyof AutomationPush; label: string; hint: string }[] = [
  { key: 'automations', label: 'Automationen: Meldungen', hint: 'Cron- und Webhook-Läufe, die etwas melden' },
  { key: 'automationErrors', label: 'Automationen: Fehler', hint: 'Fehlgeschlagene oder blockierte Läufe, notify mit Level error' },
  { key: 'notify', label: 'Nachrichten von Skripten (notify)', hint: 'POST /api/notify und hermes-ui notify' },
  { key: 'plugins', label: 'Plugins', hint: 'Meldungen eingeschalteter Plugins (ohne Inhalt)' },
]

function NotificationsSection() {
  const [keep, setKeep] = useState<KeepAliveMode>(keepAliveMode())
  const [blocked, setBlocked] = useState(false)
  const [push, setPush] = useState('')
  const [auto, setAuto] = useState<AutomationPush>(automationPush())
  const pluginsOn = useStore((s) => s.plugins.some((p) => p.enabled))
  useEffect(() => { loadAutomationPush().then(setAuto) }, [])
  // Web: a subscription this browser already has shows as on.
  useEffect(() => { if (Platform.OS === 'web') webPushEndpoint().then((e) => { if (e) setPush('on') }) }, [])
  return (
    <>
      <SettingsGroup
        title={t('Inbox')}
        description={Platform.OS === 'web'
          ? t('Solange die App läuft (auch nur im Tray), kommen neue Inbox-Einträge als Systembenachrichtigung; ein Klick öffnet den Chat.')
          : t('Solange die App läuft, kommen neue Inbox-Einträge als Systembenachrichtigung. Push bei geschlossener App braucht FCM (siehe README).')}
      >
        <SettingRow label={t('Test-Benachrichtigung')} description={t('Prüft, ob dieses Gerät Benachrichtigungen zeigen darf')}>
          <Button variant="outline" size="sm" testID="setting-test-notification" onPress={async () => { const ok = await setupNotifications(true); setBlocked(!ok); if (ok) await testNotification() }}>
            <Text>{t('Senden')}</Text>
          </Button>
        </SettingRow>
        {Platform.OS !== 'web' && (
          <SettingRow label={t('Im Hintergrund verbunden bleiben')} description={t('Android friert Apps im Hintergrund nach Sekunden ein. Eine dezente Daueranzeige hält die Verbindung offen, damit Antworten ankommen. „Immer“ kostet mehr Akku.')} stack>
            <Segmented fit value={keep} options={[{ id: 'auto', label: t('Während Hermes arbeitet') }, { id: 'always', label: t('Immer') }, { id: 'off', label: t('Aus') }]} onChange={(v) => { setKeep(v); setKeepAliveMode(v) }} />
          </SettingRow>
        )}
        {(Platform.OS !== 'web' || !isDesktop) && (
          <SettingRow
            label={Platform.OS === 'web' ? t('Push (Web Push)') : t('Push (FCM)')}
            description={!push ? t('Benachrichtigungen auch bei geschlossener App') : push === 'on' ? t('Push ist aktiv.') : push === 'denied' ? t('Benachrichtigungen sind nicht erlaubt.')
              : push === 'needs-install' ? t('Auf dem iPhone und iPad kommt Push nur in der installierten App an: Teilen → Zum Home-Bildschirm, dann dort aktivieren.')
              : push === 'unavailable' ? (Platform.OS === 'web' ? t('Dieser Browser kann keinen Web Push (oder die Seite läuft ohne HTTPS).') : t('Diese App-Version wurde ohne Firebase gebaut (google-services.json fehlt) – nur lokale Benachrichtigungen.'))
              : t('Das Backend kennt noch keinen nativen Push (Backend aktualisieren).')}
          >
            <Button variant="outline" size="sm" testID="setting-push" onPress={async () => setPush(await registerRemotePush())}><Text>{t('Aktivieren')}</Text></Button>
          </SettingRow>
        )}
      </SettingsGroup>
      {blocked && <PermissionNotice kind="notifications" />}
      <SettingsGroup title={t('Automationen und Plugins')} description={t('Welche Einträge ohne Chat eine Benachrichtigung auslösen')}>
        {AUTOMATION_SWITCHES.filter((sw) => sw.key !== 'plugins' || pluginsOn).map((sw) => (
          <SettingRow key={sw.key} label={t(sw.label)} description={t(sw.hint)}>
            <Switch value={auto[sw.key] !== false} onValueChange={(v) => { setAuto((a) => ({ ...a, [sw.key]: v })); saveAutomationPush({ [sw.key]: v }) }} accessibilityLabel={t(sw.label)} />
          </SettingRow>
        ))}
      </SettingsGroup>
    </>
  )
}

function useConnectionPath() {
  const [path, setPath] = useState<ConnectionPath | null>(null)
  useEffect(() => {
    const read = () => setPath(getBackend()?.connectionInfo() ?? null)
    read()
    const timer = setInterval(read, 2000)
    return () => clearInterval(timer)
  }, [])
  return path
}

function useDevices() {
  const [r, setR] = useState<{ devices: Device[]; current: string | null } | null>(null)
  useEffect(() => { api<{ devices: Device[]; current?: string | null }>('/api/remote').then((x) => setR({ devices: x.devices || [], current: x.current ?? null }), () => setR(null)) }, [])
  return r
}

function ConnectionSection() {
  const demo = useStore((s) => s.demo)
  const path = useConnectionPath()
  const devices = useDevices()
  const b = getBackend()
  const selected = path?.paths.find((p) => p.selected)
  const how = path ? `${path.kind === 'direct' ? t('direkt (UDP, Hole-Punching)') : path.kind === 'relay' ? t('über Relay') : '–'}${selected ? ` · ${selected.rttMs.toFixed(0)} ms` : ''}` : t('keine Verbindung')
  return (
    <>
      <SettingsGroup title={t('Backend')} description={libraryInfo()}>
        <InfoRow label={t('Pfad')} value={how} />
        {!!selected && <InfoRow label={t('Adresse')} value={selected.addr} mono />}
        <InfoRow label={t('Backend (Gateway)')} value={b?.gateway.endpointId || '–'} mono />
        {!!b?.gateway.relayUrl && <InfoRow label="Relay" value={b.gateway.relayUrl} mono />}
        <InfoRow label={t('Dieses Gerät')} value={b?.endpointId || '–'} mono />
        {!!b?.relayProblem() && <InfoRow label={t('Relay-Problem')} value={b.relayProblem()!} />}
      </SettingsGroup>
      {!!devices?.devices.length && (
        <SettingsGroup title={t('Gekoppelte Geräte')} description={t('Neue Geräte koppelst du auf dem Rechner des Backends (hermes-ui pair).')} testID="settings-devices">
          {devices.devices.map((d) => (
            <SettingRow key={d.id} label={d.name} description={`${d.remote ? t('entfernt') : t('lokal')} · ${d.via} · ${t('zuletzt {when}', { when: relTime(d.lastSeen / 1000) || t('gerade') })}`}>
              {d.id === devices.current && <Text className="text-xs text-muted-foreground">{t('dieses Gerät')}</Text>}
            </SettingRow>
          ))}
        </SettingsGroup>
      )}
      <SettingsGroup title={t('Kopplung')}>
        {demo ? (
          <SettingRow label={t('Demo-Modus')} description={t('Beispieldaten, kein Backend')}>
            <Button variant="outline" size="sm" onPress={async () => { await exitDemo(); router.replace('/pair') }}><Text>{t('Demo beenden und koppeln')}</Text></Button>
          </SettingRow>
        ) : (
          <SettingRow label={t('Verbindung vergessen')} description={t('Die App vergisst das Backend. Die Geräte-Identität bleibt, neu koppeln geht jederzeit.')}>
            <Button variant="destructive" size="sm" onPress={async () => {
              if (!(await confirm(t('Verbindung vergessen'), t('Die App vergisst das Backend. Die Geräte-Identität bleibt, neu koppeln geht jederzeit.'), t('Vergessen')))) return
              await unpair()
              router.replace('/pair')
            }}>
              <Text>{t('Vergessen')}</Text>
            </Button>
          </SettingRow>
        )}
      </SettingsGroup>
    </>
  )
}

const KEYS: [string, string][] = [
  ['⌘K', 'Suchen oder Befehl'], ['⌘N', 'Neuer Chat'], ['⌘B · ⌘I · ⌘L', 'Board · Inbox · Skills & MCPs'],
  ['⌘1–4', 'Spalte des Boards'], ['⌘,', 'Einstellungen'], ['Esc', 'Schließen, eine Ebene zurück'],
]

function AboutSection() {
  return (
    <>
      <SettingsGroup title="Hermes UI">
        <InfoRow label={t('Version')} value={String(Constants.expoConfig?.version || '–')} />
        <InfoRow label={t('Lizenz')} value="MIT" />
        <InfoRow label={t('Laufzeit')} value={libraryInfo()} />
      </SettingsGroup>
      {D && (
        <SettingsGroup title={t('Tastenkürzel')}>
          {KEYS.map(([k, what]) => (
            <SettingRow key={k} label={t(what)}><Kbd>{k}</Kbd></SettingRow>
          ))}
        </SettingsGroup>
      )}
    </>
  )
}

/** One section's content, under its head. */
export function SectionContent({ section }: { section: SettingsSection }) {
  const meta = SECTION_META[section]
  return (
    <View className="gap-6" testID={`settings-section-${section}`}>
      {D && <SectionHead title={t(meta.label)} description={t(meta.description)} />}
      {section === 'general' && <GeneralSection />}
      {section === 'bereiche' && <BereicheSection />}
      {section === 'projects' && <ProjectsSection />}
      {section === 'labels' && <LabelsSection />}
      {section === 'board' && <BoardSection />}
      {section === 'notifications' && <NotificationsSection />}
      {section === 'connection' && <ConnectionSection />}
      {section === 'plugins' && <PluginsSection />}
      {section === 'about' && <AboutSection />}
    </View>
  )
}
