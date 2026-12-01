import type { ReactNode } from 'react'
import { View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { Text } from './text'
import { Icon } from './icon'
import { TONE_ICON, TONE_SURFACE, TONE_TEXT, type Tone } from './tone'
import { cn } from '@/lib/utils'

/** A tinted box with an icon and a title, its text and buttons indented under the title (plugin notices, drift, test results). */
export function Notice({ tone = 'default', icon, title, right, children, testID, className }: { tone?: Tone; icon: LucideIcon; title: ReactNode; right?: ReactNode; children?: ReactNode; testID?: string; className?: string }) {
  return (
    <View className={cn('gap-2 rounded-xl border p-3', TONE_SURFACE[tone], className)} testID={testID}>
      <View className="flex-row items-start gap-2">
        <Icon as={icon} size={16} tone={TONE_ICON[tone]} style={{ marginTop: 2 }} />
        {typeof title === 'string' ? <Text className={cn('flex-1 font-medium', TONE_TEXT[tone])}>{title}</Text> : <View className="min-w-0 flex-1">{title}</View>}
        {right}
      </View>
      {children != null && children !== false && <View className="gap-2 pl-6">{children}</View>}
    </View>
  )
}
