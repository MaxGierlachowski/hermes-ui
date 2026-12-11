// One item of a plugin (its detail view): the sections the plugin returns, rendered with the app's own
// components. A screen on the phone (app/plugin/[id]/[item].tsx), the right pane on the desktop
// (embedded). Unknown section types show a placeholder. Buttons run the plugin's actions; an external
// action (send, delete, …) shows the backend's summary in a confirmation first and only runs after a yes.
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, Modal, Pressable, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, Circle, Columns3, Info, MessageSquare, RefreshCw, ShieldCheck, X } from 'lucide-react-native'
import { checklistHasInput, initialChecklist, type ButtonDef, type ChecklistValue, type DetailSection, type DetailView, type DraftValue, type NoticeDef } from '@shared/plugins'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Notice } from '@/components/ui/notice'
import { SectionLabel } from '@/components/ui/section-label'
import { DIALOG, OVERLAY } from '@/components/ui/dialog'
import { Markdown } from '@/components/Markdown'
import { Sheet } from '@/components/Sheet'
import { TONE_BADGE, TONE_DOT, TONE_TEXT, tone } from './PluginCard'
import { cachedBoard, detailPath, movePluginItem, moveTargets, runPluginAction, usePluginView } from '@/lib/plugins'
import { closePluginItem, showThread } from '@/lib/nav'
import { useStore } from '@/lib/store'
import { openMenu } from '@/lib/menu'
import { haptic } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { clock, t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'
import { shadow } from '@/lib/shadow'

type Confirm = { title: string; text?: string; details?: string; confirmLabel: string; external: boolean }
type Inputs = Record<string, unknown>

/** The editable values a view starts with: drafts as given, feedback fields empty, checklists ticked as the plugin says. */
const initialInputs = (view: DetailView | null): Inputs => Object.fromEntries((view?.sections || []).flatMap((s): [string, unknown][] => (
  s.type === 'draft' ? [[s.id, { ...s.value }]]
    : s.type === 'feedback' ? [[s.id, '']]
      : s.type === 'checklist' && s.id && checklistHasInput(s) ? [[s.id, initialChecklist(s)]]
        : [])))

const VARIANT = { primary: 'default', secondary: 'outline', destructive: 'destructive', ghost: 'ghost' } as const

function ActionButton({ b, busy, onRun, small }: { b: ButtonDef; busy: string | null; onRun: (b: ButtonDef) => void; small?: boolean }) {
  const running = busy === b.action
  return (
    <View className="gap-1">
      <Button variant={VARIANT[b.style || 'secondary'] ?? 'outline'} size={small ? 'sm' : 'default'} disabled={b.disabled || !!busy} onPress={() => onRun(b)} accessibilityLabel={b.label} testID={`plugin-action-${b.action}`}>
        {running ? <ActivityIndicator size="small" /> : b.effect === 'external' ? <Icon as={ShieldCheck} size={small ? 14 : 16} tone={b.style === 'primary' ? 'primary-foreground' : 'foreground'} /> : null}
        <Text>{b.label}</Text>
      </Button>
      {!!b.hint && <Text className="text-xs text-muted-foreground">{b.hint}</Text>}
    </View>
  )
}

function Block({ title, children, testID }: { title?: string; children: ReactNode; testID?: string }) {
  return (
    <View className="gap-2" testID={testID}>
      {!!title && <SectionLabel className="px-0.5">{title}</SectionLabel>}
      {children}
    </View>
  )
}

export function NoticeBox({ notice, busy, onRun }: { notice: NoticeDef; busy?: string | null; onRun?: (b: ButtonDef) => void }) {
  const tn = tone(notice.tone)
  return (
    <Notice tone={tn} icon={tn === 'danger' || tn === 'warning' ? AlertTriangle : Info} title={notice.title} testID="plugin-notice">
      {!!notice.text && <Markdown text={notice.text} />}
      {!!notice.buttons?.length && onRun && <View className="flex-row flex-wrap gap-2">{notice.buttons.map((b) => <ActionButton key={b.action} b={b} busy={busy ?? null} onRun={onRun} small />)}</View>}
    </Notice>
  )
}

function Messages({ s }: { s: Extract<DetailSection, { type: 'messages' }> }) {
  const [open, setOpen] = useState(!s.collapsed)
  const list = s.messages || []
  return (
    <Block title={s.title} testID="plugin-messages">
      <Pressable onPress={() => setOpen((o) => !o)} className="flex-row items-center gap-1.5 rounded-lg px-0.5 py-1" accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <Icon as={open ? ChevronDown : ChevronRight} size={16} tone="muted-foreground" />
        <Text className="text-sm text-muted-foreground">{list.length === 1 ? t('1 Nachricht') : t('{n} Nachrichten', { n: list.length })}</Text>
      </Pressable>
      {open && list.map((m) => (
        <View key={m.id} className="gap-1 rounded-xl border border-border bg-card p-3">
          <View className="flex-row items-baseline gap-2">
            <Text className="flex-1 text-sm font-medium" numberOfLines={1}>{m.from}</Text>
            {!!m.date && <Text className="text-xs tabular-nums text-muted-foreground">{clock(m.date)}</Text>}
          </View>
          {!!m.to && <Text className="text-xs text-muted-foreground" numberOfLines={1}>{t('an')} {m.to}</Text>}
          <Text selectable className={cn('text-foreground/90', D ? 'text-dense leading-5' : 'text-touch leading-6')}>{m.text}</Text>
        </View>
      ))}
    </Block>
  )
}

function Draft({ s, value, onChange }: { s: Extract<DetailSection, { type: 'draft' }>; value: DraftValue; onChange: (v: DraftValue) => void }) {
  const editable = s.editable !== false
  const field = (key: keyof DraftValue, label: string) => (
    <View className="flex-row items-center gap-2">
      <Text className="w-16 text-xs text-muted-foreground">{label}</Text>
      <Input className="flex-1" value={value[key]} editable={editable} onChangeText={(v) => onChange({ ...value, [key]: v })} accessibilityLabel={label} autoCapitalize="none" />
    </View>
  )
  return (
    <Block title={s.title} testID="plugin-draft">
      <View className="gap-2 rounded-xl border border-border bg-card p-3">
        {field('to', t('An'))}
        {field('cc', 'Cc')}
        {field('subject', t('Betreff'))}
        <Input multiline value={value.body} editable={editable} onChangeText={(v) => onChange({ ...value, body: v })} accessibilityLabel={t('Text')} className={cn('py-2', D ? 'min-h-[180px]' : 'min-h-[220px]')} style={{ textAlignVertical: 'top' }} />
      </View>
    </Block>
  )
}

type ChecklistSection = Extract<DetailSection, { type: 'checklist' }>

/** One item to tick: the checkbox with the title (the whole row toggles), and its own feedback, folded until opened. */
function ChecklistItem({ s, it, value, onChange, busy, onRun, first }: { s: ChecklistSection; it: ChecklistSection['items'][number]; value: { checked: boolean; feedback: string }; onChange: (v: { checked: boolean; feedback: string }) => void; busy: string | null; onRun: (b: ButtonDef) => void; first: boolean }) {
  const [open, setOpen] = useState(!!value.feedback)
  const label = s.itemFeedback?.label || t('Feedback')
  const toggle = () => onChange({ ...value, checked: !value.checked })
  return (
    <View className={cn('gap-2', D ? 'px-3 py-2.5' : 'px-3 py-3', !first && 'border-t border-border')} testID="plugin-checklist-item">
      <View className="flex-row items-start gap-3">
        {s.selectable
          ? <Checkbox checked={value.checked} onCheckedChange={toggle} accessibilityLabel={it.title} testID={`plugin-check-${it.id}`} className="mt-0.5" />
          : <Icon as={Circle} size={16} tone="muted-foreground" style={{ marginTop: 2 }} />}
        <Pressable className="min-w-0 flex-1 gap-0.5" onPress={s.selectable ? toggle : undefined} disabled={!s.selectable} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" tabIndex={-1 as 0}>
          <Text className={cn('font-medium', D ? 'text-sm' : 'text-touch', !value.checked && 'text-muted-foreground line-through')}>{it.title}</Text>
          {!!it.text && <Text className={cn('text-muted-foreground', D ? 'text-sm' : 'text-[15px] leading-5')}>{it.text}</Text>}
        </Pressable>
      </View>
      {(s.itemFeedback || it.button) && (
        <View className={cn('gap-2', D ? 'pl-7' : 'pl-[34px]')}>
          {s.itemFeedback && (open ? (
            <Input multiline autoFocus={!value.feedback} value={value.feedback} onChangeText={(v) => onChange({ ...value, feedback: v })} placeholder={s.itemFeedback.placeholder} accessibilityLabel={`${label}: ${it.title}`} className={cn('py-2', D ? 'min-h-[56px]' : 'min-h-[72px]')} style={{ textAlignVertical: 'top' }} testID={`plugin-feedback-${it.id}`} />
          ) : (
            <Pressable onPress={() => setOpen(true)} className={cn('flex-row items-center gap-1.5 self-start rounded-md', D ? 'py-0.5' : 'min-h-11 py-2 pr-2')} accessibilityRole="button" accessibilityLabel={`${label}: ${it.title}`} testID={`plugin-feedback-open-${it.id}`}>
              <Icon as={MessageSquare} size={D ? 13 : 16} tone="muted-foreground" />
              <Text className={cn('text-muted-foreground', D ? 'text-xs' : 'text-sm')}>{label}</Text>
            </Pressable>
          ))}
          {it.button && <View className="flex-row"><ActionButton b={it.button} busy={busy} onRun={onRun} small /></View>}
        </View>
      )}
    </View>
  )
}

/** A checklist with inputs: items to tick with their own feedback, a note for the whole list, its buttons (one card). */
function Checklist({ s, value, onChange, busy, onRun }: { s: ChecklistSection; value: ChecklistValue; onChange: (v: ChecklistValue) => void; busy: string | null; onRun: (b: ButtonDef) => void }) {
  const items = s.items || []
  const ticked = items.filter((it) => value.items[it.id]?.checked !== false).length
  const noteLabel = s.note?.label || t('Feedback')
  return (
    <Block title={s.title} testID="plugin-checklist">
      <View className="rounded-xl border border-border bg-card">
        {items.map((it, i) => (
          <ChecklistItem key={it.id} s={s} it={it} first={i === 0} busy={busy} onRun={onRun}
            value={value.items[it.id] || { checked: true, feedback: '' }}
            onChange={(v) => onChange({ ...value, items: { ...value.items, [it.id]: v } })} />
        ))}
        {(s.note || !!s.buttons?.length) && (
          <View className={cn('gap-3 p-3', items.length > 0 && 'border-t border-border')}>
            {s.note && (
              <View className="gap-1.5">
                <Text className="text-xs font-medium text-muted-foreground">{noteLabel}</Text>
                <Input multiline value={value.note} onChangeText={(v) => onChange({ ...value, note: v })} placeholder={s.note.placeholder} accessibilityLabel={noteLabel} className={cn('py-2', D ? 'min-h-[56px]' : 'min-h-[72px]')} style={{ textAlignVertical: 'top' }} testID="plugin-checklist-note" />
              </View>
            )}
            {!!s.buttons?.length && (
              <View className={cn('gap-2', D ? 'flex-row flex-wrap items-center' : '')}>
                {s.buttons.map((b) => <ActionButton key={b.action} b={b} busy={busy} onRun={onRun} />)}
                {s.selectable && items.length > 0 && <Text className="text-xs text-muted-foreground" testID="plugin-checklist-count">{t('{n} von {m} ausgewählt', { n: ticked, m: items.length })}</Text>}
              </View>
            )}
          </View>
        )}
      </View>
    </Block>
  )
}

function Section({ s, inputs, setInput, busy, onRun }: { s: DetailSection; inputs: Inputs; setInput: (id: string, v: unknown) => void; busy: string | null; onRun: (b: ButtonDef) => void }) {
  switch (s.type) {
    case 'markdown':
      return <Block title={s.title}><Markdown text={String(s.text || '')} /></Block>
    case 'facts':
      return (
        <Block title={s.title}>
          <View className="gap-1.5 rounded-xl border border-border bg-card p-3">
            {(s.items || []).map((f, i) => (
              <View key={`${f.label}-${i}`} className="flex-row gap-3">
                <Text className="w-28 text-xs text-muted-foreground">{f.label}</Text>
                <Text selectable className="flex-1 text-sm">{f.value}</Text>
              </View>
            ))}
          </View>
        </Block>
      )
    case 'messages':
      return <Messages s={s} />
    case 'checklist':
      if (s.id && checklistHasInput(s)) return <Checklist s={s} value={(inputs[s.id] as ChecklistValue) || initialChecklist(s)} onChange={(v) => setInput(s.id!, v)} busy={busy} onRun={onRun} />
      return (
        <Block title={s.title} testID="plugin-checklist">
          {(s.items || []).map((it) => (
            <View key={it.id} className="flex-row items-start gap-2.5 rounded-xl border border-border bg-card p-3">
              <Icon as={Circle} size={16} tone="muted-foreground" style={{ marginTop: 2 }} />
              <View className="min-w-0 flex-1 gap-1">
                <Text className="text-sm font-medium">{it.title}</Text>
                {!!it.text && <Text className="text-sm text-muted-foreground">{it.text}</Text>}
                {it.button && <View className="mt-1 flex-row"><ActionButton b={it.button} busy={busy} onRun={onRun} small /></View>}
              </View>
            </View>
          ))}
        </Block>
      )
    case 'draft':
      return <Draft s={s} value={(inputs[s.id] as DraftValue) || s.value} onChange={(v) => setInput(s.id, v)} />
    case 'feedback':
      return (
        <Block title={s.title} testID="plugin-feedback">
          <Input multiline value={String(inputs[s.id] ?? '')} onChangeText={(v) => setInput(s.id, v)} placeholder={s.placeholder} className="min-h-[72px] py-2" style={{ textAlignVertical: 'top' }} accessibilityLabel={s.title || s.button.label} />
          <View className="flex-row"><ActionButton b={{ ...s.button, disabled: s.button.disabled || !String(inputs[s.id] ?? '').trim() }} busy={busy} onRun={onRun} /></View>
        </Block>
      )
    case 'buttons':
      return <View className="flex-row flex-wrap gap-2">{(s.buttons || []).map((b) => <ActionButton key={b.action} b={b} busy={busy} onRun={onRun} />)}</View>
    case 'status': {
      const icon = s.state === 'error' ? AlertTriangle : s.state === 'success' ? CheckCircle2 : Info
      return (
        <View className={cn('flex-row items-center gap-2 rounded-xl border p-3', s.state === 'error' ? TONE_BADGE.danger : s.state === 'success' ? TONE_BADGE.success : TONE_BADGE.default)} testID="plugin-status">
          {s.state === 'loading' ? <ActivityIndicator size="small" /> : <Icon as={icon} size={16} tone="muted-foreground" />}
          <Text className={cn('flex-1 text-sm', s.state === 'error' ? TONE_TEXT.danger : s.state === 'success' ? TONE_TEXT.success : 'text-foreground/90')}>{s.text}</Text>
        </View>
      )
    }
    case 'notice':
      return <NoticeBox notice={s.notice} busy={busy} onRun={onRun} />
    default:
      return (
        <View className="rounded-xl border border-dashed border-border p-3" testID="plugin-unknown-section">
          <Text className="text-xs text-muted-foreground">{t('Dieser Abschnitt braucht eine neuere Version der App.')}</Text>
        </View>
      )
  }
}

/** The confirmation before an action; for external ones it shows the backend's summary of what will happen. */
export function ConfirmDialog({ c, onDone }: { c: Confirm | null; onDone: (yes: boolean) => void }) {
  return (
    <Modal transparent visible={!!c} animationType="fade" onRequestClose={() => onDone(false)}>
      <View className="flex-1 items-center justify-center p-4">
        <Pressable className={OVERLAY} onPress={() => onDone(false)} accessibilityRole="none" />
        {c && (
          <View className={cn(DIALOG, 'w-[520px] max-w-full gap-3 p-4')} style={shadow('lg')} testID="plugin-confirm" accessibilityRole="alert">
            <View className="flex-row items-center gap-2">
              {c.external && <Icon as={ShieldCheck} size={18} tone="primary" />}
              <Text className="flex-1 text-base font-semibold">{c.title}</Text>
            </View>
            {!!c.text && <Text className="text-sm">{c.text}</Text>}
            {!!c.details && (
              <ScrollView className="max-h-60 rounded-lg border border-border bg-muted/40 p-2.5">
                <Text selectable className="text-dense leading-5 text-foreground/90">{c.details}</Text>
              </ScrollView>
            )}
            {c.external && <Text className="text-xs text-muted-foreground">{t('Wird genau so ausgeführt. Die Freigabe gilt einmal, 5 Minuten lang und nur für diesen Stand; ändert sich etwas, fragt die App erneut.')}</Text>}
            <View className="flex-row justify-end gap-2 pt-1">
              <Button variant="outline" onPress={() => onDone(false)} testID="plugin-confirm-cancel"><Text>{t('Abbrechen')}</Text></Button>
              <Button onPress={() => onDone(true)} testID="plugin-confirm-ok"><Text>{c.confirmLabel}</Text></Button>
            </View>
          </View>
        )}
      </View>
    </Modal>
  )
}

export function PluginDetail({ plugin, item, embedded = false }: { plugin: string; item: string; embedded?: boolean }) {
  const insets = useSafeAreaInsets()
  const info = useStore((s) => s.plugins.find((p) => p.id === plugin))
  const { view, error, loading, reload, setView } = usePluginView<DetailView>(plugin, detailPath(plugin, item))
  const [inputs, setInputs] = useState<Inputs>(() => initialInputs(view))
  const [busy, setBusy] = useState<string | null>(null)
  const [dialog, setDialog] = useState<(Confirm & { resolve: (yes: boolean) => void }) | null>(null)
  const [sheet, setSheet] = useState(false)
  const moveButton = useRef<ComponentRef<typeof View>>(null)
  // A new revision (or another item) brings its own draft; edits of the previous one are gone with it.
  useEffect(() => { setInputs(initialInputs(view)) }, [view?.id, view?.revision])

  const firstTab = info?.tabs[0]?.tab || plugin
  const targets = moveTargets(cachedBoard(plugin, firstTab), view?.column)
  const confirm = (c: Confirm) => new Promise<boolean>((resolve) => setDialog({ ...c, resolve }))
  const run = async (b: ButtonDef) => {
    setBusy(b.action)
    const r = await runPluginAction({ plugin, item }, b, inputs, confirm)
    setBusy(null)
    if (!r) return
    if (r.view) { setView(r.view as DetailView); setInputs(initialInputs(r.view as DetailView)) } else reload()
    if (r.chat?.sessionId) showThread(r.chat.sessionId)
  }
  const move = async (to: string) => { haptic('select'); setSheet(false); if (await movePluginItem(plugin, item, to)) reload() }
  const moveMenu = () => {
    if (!embedded) { setSheet(true); return }
    moveButton.current?.measureInWindow((x, y, w, h) => openMenu(targets.map((c) => ({ id: c.id, text: `${t('Verschieben nach')} ${c.label}` })), { x: x + w, y: y + h, align: 'right' }, move))
  }

  return (
    <View className="flex-1 bg-background" testID="plugin-detail">
      <View className={cn('flex-row gap-1 border-b border-border', embedded ? 'items-start px-2 py-2' : 'items-center px-1 pb-1')} style={embedded ? undefined : { paddingTop: insets.top + 2 }}>
        {!embedded && <Button variant="ghost" size="icon" onPress={closePluginItem} accessibilityLabel={t('Zurück')}><Icon as={ArrowLeft} /></Button>}
        <View className={cn('min-w-0 flex-1', embedded ? 'gap-0.5 pl-2 pt-1' : 'gap-0')}>
          <Text className={cn('font-semibold', embedded ? 'text-touch leading-5' : 'text-[16px]')} numberOfLines={2} selectable>{view?.title || info?.name || plugin}</Text>
          {!!view?.subtitle && <Text className="text-xs text-muted-foreground" numberOfLines={1}>{view.subtitle}</Text>}
        </View>
        <Button variant="ghost" size={embedded ? 'icon-sm' : 'icon'} onPress={reload} accessibilityLabel={t('Neu laden')}><Icon as={RefreshCw} size={embedded ? 16 : 20} /></Button>
        {targets.length > 0 && (
          <View ref={moveButton} collapsable={false}>
            <Button variant="ghost" size={embedded ? 'icon-sm' : 'icon'} onPress={moveMenu} accessibilityLabel={t('Verschieben nach')}><Icon as={Columns3} size={embedded ? 16 : 20} /></Button>
          </View>
        )}
        {embedded && <Button variant="ghost" size="icon-sm" onPress={closePluginItem} accessibilityLabel={t('Schließen')} {...({ dataSet: { tip: `${t('Schließen')}  Esc` } } as object)}><Icon as={X} size={16} /></Button>}
      </View>
      {!view ? (
        <View className="flex-1 items-center justify-center gap-3 p-6">
          {loading ? <ActivityIndicator /> : (
            <>
              <Icon as={AlertTriangle} size={28} tone="muted-foreground" />
              <Text className="text-center text-sm text-muted-foreground">{error || t('Nicht gefunden')}</Text>
              <Button variant="outline" onPress={reload}><Text>{t('Erneut versuchen')}</Text></Button>
            </>
          )}
        </View>
      ) : (
        <ScrollView contentContainerClassName="gap-5 p-4" contentContainerStyle={{ paddingBottom: (embedded ? 0 : insets.bottom) + 32 }} keyboardShouldPersistTaps="handled">
          {view.column && (() => {
            const col = cachedBoard(plugin, firstTab)?.columns.find((c) => c.id === view.column)
            return col ? (
              <View className="flex-row items-center gap-2">
                <View className={cn('h-2 w-2 rounded-full', TONE_DOT[tone(col.tone)])} />
                <Text className="text-xs font-medium text-muted-foreground">{col.label}</Text>
              </View>
            ) : null
          })()}
          {!!error && <Text className="text-xs text-destructive">{error}</Text>}
          {view.sections.map((s, i) => (
            <Section key={('id' in s && s.id) || `${s.type}-${i}`} s={s} inputs={inputs} setInput={(id, v) => setInputs((x) => ({ ...x, [id]: v }))} busy={busy} onRun={run} />
          ))}
        </ScrollView>
      )}
      <Sheet open={sheet} onClose={() => setSheet(false)}>
        <Text className="mb-1 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('Verschieben nach')}</Text>
        {targets.map((c) => (
          <Pressable key={c.id} onPress={() => move(c.id)} className="min-h-12 flex-row items-center gap-3 rounded-lg px-2 active:bg-accent">
            <View className={cn('h-2.5 w-2.5 rounded-full', TONE_DOT[tone(c.tone)])} />
            <Text className="flex-1 text-touch">{c.label}</Text>
          </Pressable>
        ))}
      </Sheet>
      <ConfirmDialog c={dialog} onDone={(yes) => { dialog?.resolve(yes); setDialog(null) }} />
    </View>
  )
}
