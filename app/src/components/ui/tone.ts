// State colours by meaning (the tokens of src/global.css), the same everywhere: status dots, tinted
// surfaces (notices, badges), text and icons. Plugins name these tones in their views (shared/plugins.ts).
import type { Tone } from '@shared/plugins'

export type { Tone }

export const TONE_DOT: Record<Tone, string> = {
  default: 'bg-neutral',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-destructive',
  muted: 'bg-neutral/50',
}
/** Border and background of a tinted surface (badge, notice). */
export const TONE_SURFACE: Record<Tone, string> = {
  default: 'border-border bg-muted/40',
  info: 'border-info/30 bg-info/10',
  success: 'border-success/30 bg-success/10',
  warning: 'border-warning/30 bg-warning/10',
  danger: 'border-destructive/30 bg-destructive/10',
  muted: 'border-border bg-transparent',
}
export const TONE_TEXT: Record<Tone, string> = {
  default: 'text-muted-foreground',
  info: 'text-info-foreground',
  success: 'text-success-foreground',
  warning: 'text-warning-foreground',
  danger: 'text-destructive',
  muted: 'text-muted-foreground/80',
}
/** Icon tone (ui/icon) for a state. */
export const TONE_ICON = {
  default: 'muted-foreground',
  info: 'info-foreground',
  success: 'success-foreground',
  warning: 'warning-foreground',
  danger: 'destructive',
  muted: 'muted-foreground',
} as const satisfies Record<Tone, string>

export const tone = (t?: string): Tone => (t && t in TONE_DOT ? (t as Tone) : 'default')
