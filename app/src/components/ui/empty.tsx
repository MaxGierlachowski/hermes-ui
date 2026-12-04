import type { ReactNode } from 'react'
import { View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { Text } from './text'
import { Icon } from './icon'
import { cn } from '@/lib/utils'

/** The empty state of a list (board column, inbox, Skills & MCPs): a dashed box with a short line, or a title, text and an action. */
export function EmptyBox({ children, className, textClassName, testID }: { children: ReactNode; className?: string; textClassName?: string; testID?: string }) {
  return (
    <View className={cn('rounded-lg border border-dashed border-border px-3 py-6', className)} testID={testID}>
      {typeof children === 'string' ? <Text className={cn('text-center text-xs text-muted-foreground', textClassName)}>{children}</Text> : children}
    </View>
  )
}

/**
 * A whole tab with nothing to show (no results, unreachable, a plugin that does not run): the dashed box,
 * at most 480 px wide, centred in the space the tab has at every size. An empty section of a tab (a board
 * column, "Needs you") uses EmptyBox in its place instead.
 */
export function EmptyState({ icon, title, text, children, testID }: { icon?: LucideIcon; title: string; text?: string | null; children?: ReactNode; testID?: string }) {
  return (
    <View className="flex-1 items-center justify-center p-4" testID={testID}>
      <EmptyBox className="w-full max-w-[480px] items-center gap-2 px-6 py-10">
        {!!icon && <Icon as={icon} size={24} tone="muted-foreground" />}
        <Text className="text-center text-sm font-medium">{title}</Text>
        {!!text && <Text className="text-center text-xs text-muted-foreground">{text}</Text>}
        {!!children && <View className="mt-1 flex-row flex-wrap justify-center gap-2">{children}</View>}
      </EmptyBox>
    </View>
  )
}
