import { Puzzle } from 'lucide-react'
import { useBoard } from '@/lib/store'
import { t } from '@/lib/i18n'

/**
 * A plugin tab in the web UI: plugin views (board, detail, actions) render in the Hermes UI app (desktop,
 * iOS, Android, the app's web build) in v1 (ADR 0015); here a hint where to find it.
 */
export function PluginPlaceholder() {
  const tab = useBoard((s) => s.tab)
  const label = useBoard((s) => s.pluginTabs.find((p) => p.id === s.tab)?.label) || tab.replace(/^plugin:/, '')
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <Puzzle className="size-8 text-muted-foreground" />
      <p className="text-lg font-semibold">{t('„{name}“ in der App öffnen', { name: label })}</p>
      <p className="max-w-md text-sm text-muted-foreground">{t('Plugin-Tabs zeigt die Hermes-UI-App (Desktop, iOS, Android). Die Weboberfläche bekommt sie später.')}</p>
    </div>
  )
}
