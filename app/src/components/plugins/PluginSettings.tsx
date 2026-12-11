// Switching a plugin on: its state labels and the consent question (what it may do, its capabilities).
// The list and the settings page live in components/settings/ (PluginsSection, PluginSettingsPage).
import { useState } from 'react'
import type { PluginInfo } from '@shared/plugins'
import { ConfirmDialog } from './PluginDetail'
import { capabilityLabel, updatePlugin } from '@/lib/plugins'
import { t } from '@/lib/i18n'

export const STATE_LABEL: Record<PluginInfo['state'], string> = { off: 'aus', consent: 'wartet auf Zustimmung', starting: 'startet', ok: 'läuft', setup: 'Einrichtung nötig', error: 'Fehler' }
export const STATE_COLOR: Record<PluginInfo['state'], string> = { off: 'bg-neutral', consent: 'bg-warning', starting: 'bg-info', ok: 'bg-success', setup: 'bg-warning', error: 'bg-destructive' }

/** The consent question for switching a plugin on (or granting what a newer version wants). */
export function consentText(p: PluginInfo) {
  const lines = p.capabilities.map((c) => `• ${capabilityLabel(c, p.oauth)}`)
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
