// Settings → Hermes (GET/PUT /api/settings, server/src/settings.mjs): the default model per kind of work,
// Hermes' own posts in the Chat tab (opt-in per automation and the limits, server/src/proactive.mjs) and
// the cleanup service (server/src/cleanup.mjs). Everything lives on the backend, so it is the same on
// every device.
import { useCallback, useEffect, useState } from 'react'
import { View } from 'react-native'
import type { HermesSettings, ModelChoice, SettingsView } from '@shared/types'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Segmented } from '@/components/ui/segmented'
import { ModelPicker, useModelOptions } from '@/components/ModelPicker'
import { api } from '@/lib/connection'
import { DEFAULT_MODEL, decodeChoice, encodeChoice } from '@/lib/models'
import { relTime, t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'
import { SettingRow, SettingsGroup } from './parts'

type Patch = { [K in keyof HermesSettings]?: Partial<HermesSettings[K]> }

const MODEL_ROWS: { key: keyof HermesSettings['models']; label: string; hint: string }[] = [
  { key: 'chat', label: 'Chats', hint: 'Neue Chats vom Board und aus dem Chat-Tab, wenn du im Dialog kein Modell wählst' },
  { key: 'automation', label: 'Automationen', hint: 'Läufe, die Hermes UI selbst startet. Cron-Jobs behalten das Modell aus ihrer Konfiguration in Hermes.' },
  { key: 'cleanup', label: 'Aufräumen', hint: 'Der Aufräum-Dienst; ohne Wahl das Modell für Automationen' },
]
const QUIET = [null, { from: '22:00', to: '07:00' }, { from: '21:00', to: '08:00' }, { from: '23:00', to: '06:00' }]
const quietId = (q: HermesSettings['proactive']['quietHours']) => (q ? `${q.from}-${q.to}` : 'off')
const LEVELS = [{ id: 'off', label: 'Aus' }, { id: 'critical', label: 'Kritisch' }, { id: 'all', label: 'Alle' }] as const
const ACTION_TEXT = { done: 'nach Done', waiting: 'wieder in Waiting', card: 'als Karte' } as const

function numbers(values: number[], unit: (n: number) => string) {
  return values.map((n) => ({ id: String(n), label: unit(n) }))
}

export function HermesSection() {
  const [view, setView] = useState<SettingsView | null>(null)
  const [error, setError] = useState('')
  const models = useModelOptions()
  const load = useCallback(() => api<SettingsView>('/api/settings').then(setView).catch((e) => setError(String(e.message || e))), [])
  useEffect(() => { load() }, [load])

  const save = (patch: Patch) => {
    // Shown at once; the backend's answer (normalized) replaces it.
    setView((v) => (v ? { ...v, settings: { ...v.settings, ...Object.fromEntries(Object.entries(patch).map(([k, p]) => [k, { ...v.settings[k as keyof HermesSettings], ...p }])) } as HermesSettings } : v))
    api<SettingsView>('/api/settings', { method: 'PUT', json: patch }).then(setView).catch((e) => setError(String(e.message || e)))
  }

  if (!view) return <Text className="px-1 text-sm text-muted-foreground">{error || t('Lädt …')}</Text>
  const s = view.settings
  const p = s.proactive
  const c = s.cleanup
  const quietOptions = QUIET.map((q) => ({ id: quietId(q), label: q ? `${q.from}–${q.to}` : t('Aus') }))
  if (!quietOptions.some((o) => o.id === quietId(p.quietHours))) quietOptions.push({ id: quietId(p.quietHours), label: `${p.quietHours!.from}–${p.quietHours!.to}` })
  const runs = view.cleanup.lastResult

  return (
    <>
      <SettingsGroup title={t('Modelle')} description={t('Einmal festlegen, gilt für alles Neue. Standard ist das Modell, das in Hermes eingestellt ist.')} testID="setting-models">
        {MODEL_ROWS.map((m) => (
          <SettingRow key={m.key} label={t(m.label)} description={t(m.hint)} stack>
            {models
              ? <ModelPicker wide={D} options={models} value={s.models[m.key] ? encodeChoice(s.models[m.key] as ModelChoice) : DEFAULT_MODEL} onChange={(v) => save({ models: { [m.key]: decodeChoice(v) ?? null } })} />
              : <Text className="text-xs text-muted-foreground">{s.models[m.key]?.model || t('Standard')}{' · '}{t('Hermes ist gerade nicht erreichbar.')}</Text>}
          </SettingRow>
        ))}
      </SettingsGroup>

      <SettingsGroup
        title={t('Hermes im Chat')}
        description={t('Cron- und Webhook-Läufe, die Hermes für wichtig hält, kommen als Post in den Chat-Tab. Heute {n} von {max}.', { n: view.proactive.postsToday, max: p.budgetPerDay })}
        testID="setting-proactive"
      >
        <SettingRow label={t('Posts pro Tag')} description={t('Danach landet alles nur in der Inbox. Wiederholungen zählen nicht.')} stack>
          <Segmented fit value={String(p.budgetPerDay)} options={numbers([0, 3, 5, 10, 20], String)} onChange={(v) => save({ proactive: { budgetPerDay: Number(v) } })} />
        </SettingRow>
        <SettingRow label={t('Pause pro Automation')} description={t('Mindestabstand zwischen zwei Posts derselben Automation')} stack>
          <Segmented fit value={String(p.pauseMinutes)} options={numbers([0, 15, 30, 60, 120], (n) => (n ? t('{n} min', { n }) : t('Keine')))} onChange={(v) => save({ proactive: { pauseMinutes: Number(v) } })} />
        </SettingRow>
        <SettingRow label={t('Gleiches zusammenfassen')} description={t('Kommt dieselbe Meldung (fingerprint) wieder, wird der bestehende Post ergänzt statt neu gepostet')} stack>
          <Segmented fit value={String(p.dedupeDays)} options={numbers([1, 3, 7, 14, 30], (n) => (n === 1 ? t('1 Tag') : t('{n} Tage', { n })))} onChange={(v) => save({ proactive: { dedupeDays: Number(v) } })} />
        </SettingRow>
        <SettingRow label={t('Ruhezeiten')} description={t('Posts kommen trotzdem in den Chat, nur ohne Push')} stack>
          <Segmented fit value={quietId(p.quietHours)} options={quietOptions} onChange={(v) => save({ proactive: { quietHours: v === 'off' ? null : { from: v.slice(0, 5), to: v.slice(6) } } })} />
        </SettingRow>
        <SettingRow label={t('Kritisches auch in Ruhezeiten still')} description={t('Aus: kritische Posts melden sich immer')}>
          <Switch value={p.quietCritical} onValueChange={(v) => save({ proactive: { quietCritical: v } })} accessibilityLabel={t('Kritisches auch in Ruhezeiten still')} />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        title={t('Automationen')}
        description={t('Welche Automation in den Chat schreiben darf. Ohne Freigabe landet alles wie bisher nur in der Inbox.')}
        testID="setting-proactive-sources"
        footer={<Text className="px-1 text-xs text-muted-foreground">{t('Ein Lauf postet, wenn seine Antwort mit „[chat:critical] Schlagzeile“ oder „[chat:suggestion fp=…] Schlagzeile“ beginnt, oder über hermes-ui promote.')}</Text>}
      >
        {view.automations.length
          ? view.automations.map((a) => (
            <SettingRow key={a.key} label={a.group} description={[a.source, a.lastAt ? relTime(a.lastAt) : ''].filter(Boolean).join(' · ')} stack>
              <Segmented
                fit
                value={p.sources[a.key] || 'off'}
                options={LEVELS.map((l) => ({ id: l.id, label: t(l.label) }))}
                onChange={(v) => {
                  const sources = { ...p.sources }
                  if (v === 'off') delete sources[a.key]
                  else sources[a.key] = v
                  save({ proactive: { sources } })
                }}
              />
            </SettingRow>
          ))
          : <SettingRow label={t('Noch keine Automationen')} description={t('Sie erscheinen hier, sobald ein Cron- oder Webhook-Lauf etwas in die Inbox gemeldet hat.')} />}
      </SettingsGroup>

      <SettingsGroup
        title={t('Aufräumen')}
        description={t('Ein unsichtbarer Lauf schaut regelmäßig aufs Board: alte Karten nach Done, Done-Karten mit wirklich neuem Ergebnis zurück nach Waiting, versteckte Agent-Meldungen als Karte. Ohne Änderung seit dem letzten Blick kein Modellaufruf.')}
        testID="setting-cleanup"
      >
        <SettingRow label={t('Aufräumen einschalten')}>
          <Switch value={c.enabled} onValueChange={(v) => save({ cleanup: { enabled: v } })} accessibilityLabel={t('Aufräumen einschalten')} />
        </SettingRow>
        <SettingRow label={t('Wie oft')} stack>
          <Segmented fit value={String(c.intervalMinutes)} options={numbers([30, 60, 120, 240], (n) => (n < 60 ? t('{n} min', { n }) : t('{n} h', { n: n / 60 })))} onChange={(v) => save({ cleanup: { intervalMinutes: Number(v) } })} />
        </SettingRow>
        <SettingRow label={t('Karten in Waiting prüfen nach')} stack>
          <Segmented fit value={String(c.idleHours)} options={numbers([12, 24, 48, 72], (n) => t('{n} h', { n }))} onChange={(v) => save({ cleanup: { idleHours: Number(v) } })} />
        </SettingRow>
        <SettingRow
          label={t('Jetzt ausführen')}
          description={view.cleanup.running ? t('Läuft gerade …') : view.cleanup.lastRunAt ? t('Zuletzt {when}: {checked} geprüft, {changed} geändert', { when: relTime(view.cleanup.lastRunAt / 1000), checked: runs?.checked ?? 0, changed: runs?.changed ?? 0 }) : t('Noch nicht gelaufen')}
        >
          <Button variant="outline" size="sm" testID="setting-cleanup-run" onPress={() => api('/api/cleanup/run', { method: 'POST' }).then(() => setTimeout(load, 1500)).catch((e) => setError(String(e.message || e)))}>
            <Text>{t('Start')}</Text>
          </Button>
        </SettingRow>
      </SettingsGroup>

      {view.cleanup.log.length > 0 && (
        <SettingsGroup title={t('Zuletzt aufgeräumt')}>
          {view.cleanup.log.slice(0, 10).map((l) => (
            <View key={`${l.id}-${l.at}`} className="gap-0.5 px-4 py-2.5">
              <Text className="text-sm" numberOfLines={1}>{l.title} <Text className="text-sm text-muted-foreground">{t(ACTION_TEXT[l.action])}</Text></Text>
              <Text className="text-xs text-muted-foreground" numberOfLines={2}>{[relTime(l.at / 1000), l.reason].filter(Boolean).join(' · ')}</Text>
            </View>
          ))}
        </SettingsGroup>
      )}
      {!!error && <Text className="px-1 text-sm text-destructive">{error}</Text>}
    </>
  )
}
