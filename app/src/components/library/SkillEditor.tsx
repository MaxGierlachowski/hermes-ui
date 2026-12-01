// New skill / edit a skill: SKILL.md (and its supporting files) in a Markdown editor with a preview,
// the frontmatter checked while typing. A new skill also gets a name, an optional category (Hermes
// sorts skills into category folders) and the targets it is written to.
import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Platform, TextInput, View } from 'react-native'
import { useColorScheme } from 'nativewind'
import { AlertCircle, Plus } from 'lucide-react-native'
import { skillProblems } from '@shared/library'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Markdown } from '@/components/Markdown'
import { api } from '@/lib/connection'
import { createSkill, errorText, rowOf, saveSkill, skillDetail, skillTemplate, useLibrary } from '@/lib/library'
import { NO_TARGETS } from '@/lib/library'
import { THEME } from '@/lib/theme'
import { isWebDesktop as D } from '@/lib/web-input'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { Chip, Field, Panel, TargetPicker, useWide } from './parts'

const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace' })

/** A multi-line monospace field (SKILL.md, JSON). */
export function CodeInput({ value, onChangeText, placeholder, minHeight = 320, testID }: { value: string; onChangeText: (v: string) => void; placeholder?: string; minHeight?: number; testID?: string }) {
  const { colorScheme } = useColorScheme()
  return (
    <TextInput
      testID={testID}
      multiline
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={THEME[colorScheme === 'dark' ? 'dark' : 'light']['muted-foreground']}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      textAlignVertical="top"
      className="rounded-lg border border-input bg-background px-3 py-2.5 text-foreground dark:bg-input/30"
      style={{ minHeight, fontFamily: MONO, fontSize: 12.5, lineHeight: 19 }}
      {...({ dataSet: { hkField: '' } } as object)}
    />
  )
}

export function SkillEditor({ name: editName, target: editTarget, onClose }: { name?: string; target?: string; onClose: () => void }) {
  const editing = !!editName
  const targets = useLibrary((s) => s.inv?.targets ?? NO_TARGETS)
  const wide = useWide()
  const [name, setName] = useState(editName ?? '')
  const [category, setCategory] = useState('')
  const [pick, setPick] = useState<string[]>(() => targets.filter((tg) => tg.enabled && tg.writable).map((tg) => tg.id))
  const [files, setFiles] = useState<string[]>(['SKILL.md'])
  const [file, setFile] = useState('SKILL.md')
  const [texts, setTexts] = useState<Record<string, string>>({})
  const [orig, setOrig] = useState<Record<string, string>>({})
  const [newFile, setNewFile] = useState<string | null>(null)
  const [view, setView] = useState<'edit' | 'preview'>('edit')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  // Start: the existing SKILL.md (edit) or the template (new).
  useEffect(() => {
    if (editing) {
      skillDetail(editName!, editTarget!).then((d) => {
        setFiles(d.files.map((f) => f.path))
        setTexts({ 'SKILL.md': d.skillMd ?? '' })
        setOrig({ 'SKILL.md': d.skillMd ?? '' })
      }, (e) => setError(errorText(e))).finally(() => setLoading(false))
    } else {
      skillTemplate('my-skill').then((r) => setTexts({ 'SKILL.md': r.skillMd }), () => setTexts({ 'SKILL.md': '---\nname: my-skill\ndescription: \n---\n\n# my-skill\n' })).finally(() => setLoading(false))
    }
  }, [])
  // A new skill: the name in the frontmatter follows the name field.
  useEffect(() => {
    if (editing || !name) return
    setTexts((x) => ({ ...x, 'SKILL.md': (x['SKILL.md'] ?? '').replace(/^(---\n(?:[\s\S]*?\n)?name:)[^\n]*/, `$1 ${name}`).replace(/^# .*$/m, `# ${name}`) }))
  }, [name, loading])
  // Another file of the skill: loaded once.
  useEffect(() => {
    if (!editing || texts[file] != null) return
    api<{ text: string | null; binary: boolean }>(`/api/library/skills/${encodeURIComponent(editName!)}/file?target=${encodeURIComponent(editTarget!)}&path=${encodeURIComponent(file)}`)
      .then((r) => { const v = r.binary ? '' : r.text ?? ''; setTexts((x) => ({ ...x, [file]: v })); setOrig((x) => ({ ...x, [file]: v })) }, (e) => setError(errorText(e)))
  }, [file])

  const text = texts[file] ?? ''
  const problems = useMemo(() => skillProblems(texts['SKILL.md'] ?? '', editing ? undefined : name || undefined, t), [texts['SKILL.md'], name])
  const changed = Object.keys(texts).filter((f) => texts[f] !== orig[f])
  const nameOk = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)
  const can = !busy && !loading && !problems.length && (editing ? changed.length > 0 : nameOk && pick.length > 0)
  const row = editing ? rowOf({ kind: 'skill', name: editName! }) : null
  const others = row?.managed ? row.resolved.filter((id) => id !== editTarget) : []

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      if (editing) await saveSkill(editName!, editTarget!, Object.fromEntries(changed.map((f) => [f, texts[f]])))
      else await createSkill({ name, category: category.trim() || null, skillMd: texts['SKILL.md'], targets: pick })
      onClose()
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }

  const md = (texts['SKILL.md'] ?? '').replace(/^---\n[\s\S]*?\n---\n?/, '')
  const isMd = /\.(md|markdown)$/i.test(file)
  return (
    <Panel
      open
      onClose={onClose}
      width={wide ? 860 : undefined}
      testID="skill-editor"
      title={editing ? t('„{name}“ bearbeiten', { name: editName! }) : t('Neuer Skill')}
      subtitle={editing ? t('Kopie in {target}', { target: targets.find((tg) => tg.id === editTarget)?.label ?? editTarget ?? '' }) + (others.length ? ` · ${t('geht auch an {n} weitere Ziele', { n: others.length })}` : '') : t('Ein Ordner mit SKILL.md: Frontmatter mit name und description, darunter die Anleitung.')}
      footer={
        <>
          {!!error && <Text className="mr-auto flex-1 text-xs text-destructive" numberOfLines={3} testID="editor-error">{error}</Text>}
          <Button variant="ghost" onPress={onClose}><Text>{t('Abbrechen')}</Text></Button>
          <Button disabled={!can} onPress={save} testID="skill-save">{busy && <ActivityIndicator size="small" color="#fff" />}<Text>{editing ? t('Speichern') : t('Anlegen')}</Text></Button>
        </>
      }
    >
      {!editing && (
        <View className={cn('gap-4', wide && 'flex-row')}>
          <View className="flex-1"><Field label={t('Name')} hint={t('Ordnername: Buchstaben, Ziffern, - _ .')}><Input testID="skill-name" value={name} onChangeText={setName} placeholder="my-skill" autoCapitalize="none" autoCorrect={false} /></Field></View>
          <View className="flex-1"><Field label={t('Kategorie (optional)')} hint={t('Nur Hermes: Unterordner in skills/')}><Input value={category} onChangeText={setCategory} placeholder="productivity" autoCapitalize="none" autoCorrect={false} /></Field></View>
        </View>
      )}
      {!editing && <Field label={t('Ziele')}><TargetPicker targets={targets} value={pick} onChange={setPick} /></Field>}
      {editing && (
        <View className="flex-row flex-wrap items-center gap-1.5">
          {files.map((f) => <Chip key={f} on={f === file} label={`${f}${texts[f] != null && texts[f] !== orig[f] ? ' •' : ''}`} onPress={() => { setFile(f); setView('edit') }} />)}
          {newFile == null ? (
            <Button size="sm" variant="ghost" onPress={() => setNewFile('references/')}><Icon as={Plus} size={13} /><Text>{t('Datei')}</Text></Button>
          ) : (
            <View className="flex-row items-center gap-1.5">
              <Input value={newFile} onChangeText={setNewFile} autoFocus autoCapitalize="none" autoCorrect={false} className="w-48" onSubmitEditing={() => { const f = newFile.trim(); if (f && !files.includes(f)) { setFiles([...files, f]); setTexts((x) => ({ ...x, [f]: '' })); setOrig((x) => ({ ...x, [f]: undefined as unknown as string })); setFile(f) } setNewFile(null) }} />
              <Button size="sm" variant="ghost" onPress={() => setNewFile(null)}><Text>{t('Abbrechen')}</Text></Button>
            </View>
          )}
        </View>
      )}
      <View className="gap-2">
        <View className="flex-row items-center gap-2">
          <Text className="flex-1 font-mono text-xs text-muted-foreground">{file}</Text>
          {isMd && <Segmented value={view} onChange={setView} options={[{ id: 'edit', label: t('Bearbeiten') }, { id: 'preview', label: t('Vorschau'), testID: 'editor-preview' }]} />}
        </View>
        {loading ? <ActivityIndicator /> : view === 'preview' && isMd ? (
          <View className="min-h-[320px] rounded-lg border border-border bg-card px-4 py-1" testID="editor-preview-body"><Markdown text={file === 'SKILL.md' ? md : text} /></View>
        ) : (
          <CodeInput testID="skill-text" value={text} onChangeText={(v) => setTexts((x) => ({ ...x, [file]: v }))} minHeight={wide ? 380 : 300} />
        )}
        {problems.length > 0 && (
          <View className="gap-1 rounded-md bg-destructive/5 px-3 py-2" testID="skill-problems">
            {problems.map((p) => <View key={p} className="flex-row items-center gap-1.5"><Icon as={AlertCircle} size={13} tone="destructive" /><Text className="text-xs text-destructive">{p}</Text></View>)}
          </View>
        )}
        {D && <Text className="text-[11px] text-muted-foreground">{t('Vor jedem Speichern legt Hermes UI eine .bak-Kopie neben die Datei.')}</Text>}
      </View>
    </Panel>
  )
}
