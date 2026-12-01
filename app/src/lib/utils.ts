import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The type scale of tailwind.config.js: without this, tailwind-merge takes text-meta for a colour and
// drops it next to text-muted-foreground.
export const FONT_SIZES = ['meta', 'label', 'dense', 'touch', 'title'] as const
const twMerge = extendTailwindMerge({ extend: { classGroups: { 'font-size': [{ text: [...FONT_SIZES] }] } } })

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
