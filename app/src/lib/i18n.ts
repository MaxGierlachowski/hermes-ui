// Same texts as the web UI: German source strings are the keys, English (shared/i18n-en.ts) the translation.
import { EN } from '@shared/i18n-en'

export type Lang = 'de' | 'en'
const deviceLocale = (() => { try { return Intl.DateTimeFormat().resolvedOptions().locale || 'en' } catch { return 'en' } })()
export const lang: Lang = deviceLocale.toLowerCase().startsWith('de') ? 'de' : 'en'

export function t(key: string, vars: Record<string, string | number> = {}) {
  // A missing key (e.g. a lookup for a value the app does not know yet) must not take the screen down.
  if (typeof key !== 'string') return ''
  const s = lang === 'de' ? key : (EN[key] ?? key)
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''))
}

export function relTime(ts?: number) {
  if (!ts) return ''
  const d = Date.now() / 1000 - ts
  if (d < 60) return t('gerade')
  if (d < 3600) return `${Math.floor(d / 60)} min`
  if (d < 86400) return `${Math.floor(d / 3600)} h`
  return SHORT_DATE.format(ts * 1000)
}
// Created once: toLocale…String builds a new formatter on every call (once per message in a long thread).
const LOCALE = lang === 'de' ? 'de-DE' : 'en-GB'
const SHORT_DATE = new Intl.DateTimeFormat(LOCALE, { day: '2-digit', month: '2-digit' })
const CLOCK = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'short', timeStyle: 'short' })
export const clock = (ts?: number) => (ts ? CLOCK.format(ts * 1000) : '')
const HM = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' })
const WEEKDAY_HM = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
/** The time of day, "14:05" (the Chat tab's messages). */
export const hm = (ts?: number) => (ts ? HM.format(ts * 1000) : '')
const DAY = new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' })
/** A day divider: "Heute", "Gestern", else "Mittwoch, 2. Dezember". */
export function dayLabel(ts: number, nowMs = Date.now()) {
  const d = new Date(ts * 1000)
  const today = new Date(nowMs)
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000)
  return days === 0 ? t('Heute') : days === 1 ? t('Gestern') : DAY.format(d)
}
/** A time ahead: "15:00" today, "morgen 09:00", later "Mi., 09:00". */
export function atTime(ts: number, nowMs = Date.now()) {
  const d = new Date(ts * 1000)
  const today = new Date(nowMs)
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86400000)
  if (days <= 0) return HM.format(d)
  if (days === 1) return t('morgen {time}', { time: HM.format(d) })
  return WEEKDAY_HM.format(d)
}
/** Time left: "2 h 10 min", "45 min", "< 1 min". */
export function timeLeft(ts: number, nowMs = Date.now()) {
  const m = Math.ceil((ts * 1000 - nowMs) / 60000)
  if (m <= 0) return ''
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  if (h >= 48) return t('{d} Tagen', { d: Math.round(h / 24) })
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
}
