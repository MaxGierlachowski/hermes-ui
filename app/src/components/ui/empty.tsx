import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Text } from './text'
import { cn } from '@/lib/utils'

/** The empty state of a list (board column, inbox, Skills & MCPs): a dashed box with a short line, or a title, text and an action. */
export function EmptyBox({ children, className, textClassName, testID }: { children: ReactNode; className?: string; textClassName?: string; testID?: string }) {
  return (
    <View className={cn('rounded-lg border border-dashed border-border px-3 py-6', className)} testID={testID}>
      {typeof children === 'string' ? <Text className={cn('text-center text-xs text-muted-foreground', textClassName)}>{children}</Text> : children}
    </View>
  )
}
