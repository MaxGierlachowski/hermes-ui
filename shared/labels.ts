// Projects and labels (two levels of separation, docs/decisions/0024-projects-and-labels.md):
//  - a project in Hermes UI is a Hermes profile (own soul, memory, skills, state.db),
//  - a label inside a project is a Hermes project (`projects.*` on the gateway). Every chat has exactly
//    one, fixed when it is created; `default` is the implicit label of every chat no Hermes project claims.

export const DEFAULT_LABEL = 'default'

/**
 * The fixed label palette. Hermes stores a project's colour as a CSS colour, so the hex value here is what
 * the backend writes (the Hermes desktop app shows the same colour); the app paints the key's theme token
 * (`label-<key>` in tailwind.config.js), never the stored value.
 */
export const LABEL_COLORS = {
  gray: '#71717a',
  red: '#ef4444',
  orange: '#f97316',
  amber: '#f59e0b',
  green: '#22c55e',
  teal: '#14b8a6',
  blue: '#3b82f6',
  indigo: '#6366f1',
  purple: '#a855f7',
  pink: '#ec4899',
} as const
export type LabelColor = keyof typeof LABEL_COLORS
export const LABEL_COLOR_KEYS = Object.keys(LABEL_COLORS) as LabelColor[]
export const isLabelColor = (c: unknown): c is LabelColor => typeof c === 'string' && c in LABEL_COLORS

/** A label as the app shows it. `path`: the folder chats of this label run in (none for Default). */
export type Label = { id: string; name: string; color: LabelColor; path: string | null; isDefault: boolean }
/** GET /api/labels. `supported`: the gateway has `projects.*`; without it there is only Default. */
export type LabelList = { supported: boolean; labels: Label[]; profile: string }

/** A Hermes profile as a project of Hermes UI (GET /api/profiles). */
export type ProjectProfile = { name: string; label: string; description: string; isDefault: boolean; active: boolean; hasAvatar: boolean }
export type ProfileList = { supported: boolean; active: string; profiles: ProjectProfile[] }
/** GET /api/profiles/<name>: what the project editor shows (`profiles.describe`). */
export type ProfileDetail = { name: string; description: string; soul: string; model: { provider: string; default: string } }

function rgbOf(color: string): [number, number, number] | null {
  const c = color.trim().toLowerCase()
  let m = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/)
  if (m) {
    const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1]
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
  }
  m = c.match(/^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/)
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])]
  m = c.match(/^hsla?\(\s*([\d.]+)(?:deg)?[ ,]+([\d.]+)%[ ,]+([\d.]+)%/)
  if (!m) return null
  const [h, s, l] = [Number(m[1]) / 360, Number(m[2]) / 100, Number(m[3]) / 100]
  const f = (n: number) => {
    const k = (n + h * 12) % 12
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
  }
  return [f(0), f(8), f(4)]
}

/** The palette key for a colour Hermes stored (ours, or one the desktop app picked): the nearest swatch. */
export function labelColorOf(stored: string | null | undefined): LabelColor {
  if (!stored) return 'gray'
  if (isLabelColor(stored)) return stored
  const rgb = rgbOf(stored)
  if (!rgb) return 'gray'
  let best: LabelColor = 'gray'
  let bestD = Infinity
  for (const key of LABEL_COLOR_KEYS) {
    const [r, g, b] = rgbOf(LABEL_COLORS[key])!
    const d = (r - rgb[0]) ** 2 + (g - rgb[1]) ** 2 + (b - rgb[2]) ** 2
    if (d < bestD) { bestD = d; best = key }
  }
  return best
}
