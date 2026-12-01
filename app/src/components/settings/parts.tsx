// The building blocks of Settings: a group (section label + card of rows), a row with its label and
// description on the left and the control on the right, a read-only value row, and the page head of a
// section, and a phone screen's header. Desktop is dense (mouse); touch screens get the app's touch sizes and, for wide controls
// (segments), the control under its label.
import { Children, Fragment, isValidElement, type ReactNode } from 'react'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowLeft } from 'lucide-react-native'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Card } from '@/components/ui/card'
import { SectionLabel } from '@/components/ui/section-label'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'

/** A titled group of rows in one card, hairlines between the rows. */
export function SettingsGroup({ title, description, children, testID, footer }: { title?: string; description?: string; children: ReactNode; testID?: string; footer?: ReactNode }) {
  const rows = Children.toArray(children).filter((c) => isValidElement(c))
  return (
    <View className="gap-2" testID={testID}>
      {(!!title || !!description) && (
        <View className="gap-0.5 px-1">
          {!!title && <SectionLabel>{title}</SectionLabel>}
          {!!description && <Text className="text-xs text-muted-foreground">{description}</Text>}
        </View>
      )}
      <Card className="overflow-hidden">
        {rows.map((r, i) => <Fragment key={i}>{i > 0 && <View className="ml-4 h-px bg-border" />}{r}</Fragment>)}
      </Card>
      {footer}
    </View>
  )
}

/** Label and description on the left, the control on the right; `stack` puts a wide control under the text on a phone. */
export function SettingRow({ label, description, children, stack, testID, className }: { label: ReactNode; description?: ReactNode; children?: ReactNode; stack?: boolean; testID?: string; className?: string }) {
  const under = stack && !D
  return (
    <View className={cn(under ? 'gap-3' : 'flex-row items-center gap-4', D ? 'min-h-12 px-4 py-2.5' : 'min-h-14 px-4 py-3', className)} testID={testID}>
      <View className={cn('min-w-0 gap-0.5', !under && 'flex-1')}>
        {typeof label === 'string' ? <Text className={cn('font-medium', D ? 'text-dense' : 'text-touch')}>{label}</Text> : label}
        {typeof description === 'string' ? <Text className="text-xs text-muted-foreground">{description}</Text> : description}
      </View>
      {children != null && <View className={cn(under ? 'self-stretch' : 'shrink-0 flex-row items-center gap-2')}>{children}</View>}
    </View>
  )
}

/** A read-only value (connection details): label left, the value right, monospace for ids and addresses. */
export function InfoRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <View className={cn('flex-row items-start gap-4 px-4', D ? 'py-2' : 'py-2.5')}>
      <Text className={cn('w-36 shrink-0 text-muted-foreground', D ? 'text-dense' : 'text-sm')}>{label}</Text>
      <Text selectable className={cn('min-w-0 flex-1 text-right', mono ? 'font-mono text-xs' : D ? 'text-dense' : 'text-sm')} numberOfLines={2}>{value}</Text>
    </View>
  )
}

/** The head of a section page: its title and one muted line. */
export function SectionHead({ title, description, right }: { title: string; description?: string; right?: ReactNode }) {
  return (
    <View className="flex-row items-end gap-3 pb-1">
      <View className="min-w-0 flex-1 gap-1">
        <Text className="text-lg font-semibold tracking-tight">{title}</Text>
        {!!description && <Text className="text-sm text-muted-foreground">{description}</Text>}
      </View>
      {right}
    </View>
  )
}

/** A phone screen's header in Settings: back and the title, like the other screens of the app. */
export function ScreenHeader({ title, onBack, right }: { title: string; onBack: () => void; right?: ReactNode }) {
  const insets = useSafeAreaInsets()
  return (
    <View className="flex-row items-center gap-1 border-b border-border bg-background px-1 pb-1" style={{ paddingTop: insets.top + 2 }}>
      <Button variant="ghost" size="icon" onPress={onBack} accessibilityLabel={t('Zurück')} testID="settings-back"><Icon as={ArrowLeft} /></Button>
      <Text className="flex-1 text-title font-semibold" numberOfLines={1}>{title}</Text>
      {right}
    </View>
  )
}
