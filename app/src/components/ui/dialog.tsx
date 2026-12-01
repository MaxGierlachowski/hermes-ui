// The web UI's dialog (wide screens): a dimmed, slightly blurred backdrop, the popover surface with a
// hairline ring, a 16 px title with a muted line under it and a ghost close button (New chat, the
// Skills & MCPs dialogs, plugin confirmations).
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { X } from 'lucide-react-native'
import { Text } from './text'
import { Button } from './button'
import { Icon } from './icon'
import { t } from '@/lib/i18n'

export const OVERLAY = 'absolute inset-0 bg-black/10 web:backdrop-blur-[2px] dark:bg-black/40'
export const DIALOG = 'overflow-hidden rounded-xl border border-foreground/10 bg-popover'

export function DialogHeader({ title, subtitle, onClose, closeTestID }: { title: ReactNode; subtitle?: ReactNode; onClose: () => void; closeTestID?: string }) {
  return (
    <View className="flex-row items-start gap-2 pl-4 pr-2 pt-3">
      <View className="flex-1 gap-1 pt-1">
        {typeof title === 'string' ? <Text className="text-base font-medium leading-none">{title}</Text> : title}
        {typeof subtitle === 'string' ? <Text className="text-sm text-muted-foreground">{subtitle}</Text> : subtitle}
      </View>
      <Button variant="ghost" size="icon-sm" onPress={onClose} accessibilityLabel={t('Schließen')} testID={closeTestID}><Icon as={X} size={16} /></Button>
    </View>
  )
}
