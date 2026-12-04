import { Text } from './text'
import { cn } from '@/lib/utils'

/** The small uppercase heading over a group (settings sections, detail blocks, sheets). */
export function SectionLabel({ children, className }: { children: string; className?: string }) {
  return <Text className={cn('text-xs font-semibold uppercase tracking-wide text-muted-foreground', className)}>{children}</Text>
}
