// The "new chat" model picker: pins the model of that one chat (GET /api/models, Hermes' model.options of
// this backend's profile). "Default" sends no model, so the gateway's default applies; the picker is not
// there at all while the backend cannot list models (gateway offline, older backend). No visible label:
// the trigger shows the model. Wide layout: a dropdown under the trigger (a native menu in the desktop
// app); phone: full width, the list in a bottom sheet. Rate-limited models are listed but not pickable.
import { useEffect, useRef, useState, type ComponentRef } from 'react'
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native'
import { Check, ChevronDown } from 'lucide-react-native'
import type { ModelOptions } from '@shared/types'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { SectionLabel } from '@/components/ui/section-label'
import { Sheet } from '@/components/Sheet'
import { openMenu, type MenuItem } from '@/lib/menu'
import { modelOptions } from '@/lib/store'
import { pickerRows, usableOptions, type PickerRow } from '@/lib/models'
import { hm, t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

// The last answer, so a reopened dialog shows the picker at once while a fresh list loads.
let cached: ModelOptions | null = null

/** The list for the picker, loaded when the new-chat flow opens; null = no picker. */
export function useModelOptions() {
  const [options, setOptions] = useState(cached)
  useEffect(() => {
    let active = true
    modelOptions()
      .then((loaded) => { cached = loaded; if (active) setOptions(loaded) })
      .catch(() => { /* gateway offline or older backend: no picker, chats use the gateway default */ })
    return () => { active = false }
  }, [])
  return usableOptions(options)
}

const limitText = (until: string | null) => (until ? t('limitiert bis {time}', { time: hm(Date.parse(until) / 1000) }) : t('limitiert'))
const defaultText = (current: string | null) => (current ? t('Standard ({model})', { model: current }) : t('Standard'))

function label(rows: PickerRow[], value: string) {
  const row = rows.find((r) => r.kind === 'model' && r.value === value)
  return row?.kind === 'model' ? row.model : defaultText(rows[0].kind === 'default' ? rows[0].current : null)
}

export function ModelPicker({ options, value, onChange, wide }: { options: ModelOptions; value: string; onChange: (value: string) => void; wide: boolean }) {
  const rows = pickerRows(options)
  const trigger = useRef<ComponentRef<typeof Pressable>>(null)
  const [sheet, setSheet] = useState(false)
  const { height } = useWindowDimensions()

  const open = () => {
    if (!wide) { setSheet(true); return }
    const items: MenuItem[] = rows.flatMap((r, i): MenuItem[] => {
      if (r.kind === 'default') return [{ id: r.value, text: defaultText(r.current), checked: value === r.value }, '-']
      if (r.kind === 'provider') return [{ id: `provider:${i}`, text: r.name, header: true }]
      return [{ id: r.value, text: r.model, checked: value === r.value, enabled: !r.limited, ...(r.limited ? { hint: limitText(r.until) } : {}) }]
    })
    trigger.current?.measureInWindow((x, y, w, h) => openMenu(items, { x, y: y + h + 4, width: Math.max(w, 300) }, onChange))
  }

  return (
    <>
      <Button
        ref={trigger}
        variant="outline"
        size="sm"
        onPress={open}
        accessibilityRole="combobox"
        accessibilityLabel={t('Modell')}
        {...(wide ? ({ dataSet: { tip: t('Modell') } } as object) : {})}
        className={cn('justify-between', wide ? 'max-w-60' : 'w-full')}
        testID="model-picker"
      >
        <Text className="shrink" numberOfLines={1}>{label(rows, value)}</Text>
        <Icon as={ChevronDown} size={14} tone="muted-foreground" />
      </Button>
      {!wide && (
        <Sheet open={sheet} onClose={() => setSheet(false)}>
          <SectionLabel className="mb-1 px-1">{t('Modell wählen')}</SectionLabel>
          <ScrollView style={{ maxHeight: height * 0.6 }} accessibilityRole="menu">
            {rows.map((r, i) => r.kind === 'provider' ? (
              <Text key={`p${i}`} className="px-2 pb-1 pt-3 text-xs font-medium text-muted-foreground">{r.name}</Text>
            ) : (
              <Pressable
                key={r.value}
                disabled={r.kind === 'model' && r.limited}
                onPress={() => { setSheet(false); onChange(r.value) }}
                accessibilityRole="menuitem"
                accessibilityState={{ disabled: r.kind === 'model' && r.limited, checked: value === r.value }}
                className={cn('min-h-12 flex-row items-center gap-3 rounded-lg px-2 active:bg-accent', r.kind === 'model' && r.limited && 'opacity-50')}
              >
                <View className="flex-1">
                  <Text className="text-touch" numberOfLines={1}>{r.kind === 'default' ? defaultText(r.current) : r.model}</Text>
                  {r.kind === 'model' && r.limited && <Text className="text-xs text-muted-foreground">{limitText(r.until)}</Text>}
                </View>
                {value === r.value && <Icon as={Check} size={18} tone="primary" />}
              </Pressable>
            ))}
          </ScrollView>
        </Sheet>
      )}
    </>
  )
}
