// Import a skill: paste a SKILL.md, upload a folder or a .zip (web and desktop), clone a public git
// repository, or install from Hermes' registry. Every source ends as a new skill in the chosen targets.
import { useState } from 'react'
import { ActivityIndicator, Platform, Pressable, View } from 'react-native'
import { FolderUp, GitBranch, PackageSearch, Search } from 'lucide-react-native'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { errorText, importSkill, registrySearch, useLibrary, type ImportBody } from '@/lib/library'
import { NO_TARGETS } from '@/lib/library'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { Field, Panel, TargetPicker, useWide } from './parts'
import { CodeInput } from './SkillEditor'

type Source = 'paste' | 'upload' | 'git' | 'registry'
const MAX_UPLOAD = 10 * 1024 * 1024

/** Web: a file dialog for a folder (webkitdirectory) or a .zip, read as base64. */
function pickFiles(folder: boolean): Promise<{ files?: { path: string; base64: string }[]; zip?: string; label: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (folder) input.setAttribute('webkitdirectory', '')
    else input.accept = '.zip,application/zip'
    input.onchange = async () => {
      const list = [...(input.files ?? [])]
      if (!list.length) return resolve(null)
      if (list.reduce((n, f) => n + f.size, 0) > MAX_UPLOAD) { resolve({ label: t('Zu groß (max. 10 MB)') }); return }
      const b64 = (f: File) => f.arrayBuffer().then((buf) => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s) })
      if (!folder) resolve({ zip: await b64(list[0]), label: list[0].name })
      else resolve({ files: await Promise.all(list.map(async (f) => ({ path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, base64: await b64(f) }))), label: `${list.length} ${t('Dateien')}` })
    }
    input.click()
  })
}

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const targets = useLibrary((s) => s.inv?.targets ?? NO_TARGETS)
  const hermesCli = useLibrary((s) => s.inv?.hermesCli ?? false)
  const wide = useWide()
  const [source, setSource] = useState<Source>('paste')
  const [pick, setPick] = useState<string[]>(() => targets.filter((tg) => tg.enabled && tg.writable).map((tg) => tg.id))
  const [text, setText] = useState('')
  const [upload, setUpload] = useState<{ files?: { path: string; base64: string }[]; zip?: string; label: string } | null>(null)
  const [url, setUrl] = useState('')
  const [candidates, setCandidates] = useState<{ rel: string; name: string }[] | null>(null)
  const [subdir, setSubdir] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [results, setResults] = useState<{ id: string; name: string; description: string; source: string }[] | null>(null)
  const [regId, setRegId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const body = (): ImportBody | null => {
    if (source === 'paste') return text.trim() ? { source, skillMd: text, targets: pick } : null
    if (source === 'upload') return upload?.files ? { source, files: upload.files, targets: pick } : upload?.zip ? { source, zip: upload.zip, targets: pick } : null
    if (source === 'git') return /^https:\/\//.test(url.trim()) ? { source, url: url.trim(), ...(subdir != null ? { subdir } : {}), targets: pick } : null
    return regId ? { source, id: regId, targets: pick } : null
  }
  const go = async () => {
    const b = body()
    if (!b) return
    setBusy(true)
    setError(null)
    try {
      const r = await importSkill(b)
      if (r.candidates) { setCandidates(r.candidates); return }
      onClose()
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  const search = async () => {
    setBusy(true)
    setError(null)
    try { setResults((await registrySearch(q)).results) } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }

  const sources: { id: Source; label: string }[] = [
    { id: 'paste', label: t('Einfügen') },
    ...(Platform.OS === 'web' ? [{ id: 'upload' as const, label: t('Hochladen') }] : []),
    { id: 'git', label: 'Git' },
    ...(hermesCli ? [{ id: 'registry' as const, label: t('Registry') }] : []),
  ]
  return (
    <Panel
      open
      onClose={onClose}
      width={wide ? 680 : undefined}
      testID="import-dialog"
      title={t('Skill importieren')}
      subtitle={t('Aus einem Text, einem Ordner oder ZIP, einem Git-Repository oder Hermes’ Registry.')}
      footer={
        <>
          {!!error && <Text className="mr-auto flex-1 text-xs text-destructive" numberOfLines={3}>{error}</Text>}
          <Button variant="ghost" onPress={onClose}><Text>{t('Abbrechen')}</Text></Button>
          <Button disabled={busy || !body() || !pick.length} onPress={go} testID="import-apply">{busy && <ActivityIndicator size="small" color="#fff" />}<Text>{t('Importieren')}</Text></Button>
        </>
      }
    >
      <View className="flex-row"><Segmented value={source} onChange={(v) => { setSource(v); setError(null) }} options={sources} /></View>
      {source === 'paste' && (
        <Field label="SKILL.md" hint={t('Mit Frontmatter (name, description); der Name wird zum Ordner.')}>
          <CodeInput testID="import-text" value={text} onChangeText={setText} placeholder={'---\nname: my-skill\ndescription: …\n---\n\n# my-skill\n'} minHeight={240} />
        </Field>
      )}
      {source === 'upload' && (
        <View className="gap-3">
          <View className="flex-row gap-2">
            <Button variant="outline" onPress={async () => setUpload(await pickFiles(true))}><Icon as={FolderUp} size={15} /><Text>{t('Ordner wählen')}</Text></Button>
            <Button variant="outline" onPress={async () => setUpload(await pickFiles(false))}><Icon as={PackageSearch} size={15} /><Text>{t('ZIP wählen')}</Text></Button>
          </View>
          <Text className="text-xs text-muted-foreground">{upload ? upload.label : t('Der Ordner (oder das ZIP) mit SKILL.md und seinen Dateien, höchstens 10 MB.')}</Text>
        </View>
      )}
      {source === 'git' && (
        <View className="gap-3">
          <Field label={t('Repository')} hint={t('Öffentliche https-URL; ein flacher Klon, nur SKILL.md-Ordner werden übernommen.')}>
            <View className="flex-row items-center gap-2">
              <Icon as={GitBranch} size={16} tone="muted-foreground" />
              <Input testID="import-git" value={url} onChangeText={(v) => { setUrl(v); setCandidates(null); setSubdir(null) }} placeholder="https://github.com/owner/skills" autoCapitalize="none" autoCorrect={false} className="flex-1 font-mono" />
            </View>
          </Field>
          {candidates && (
            <Field label={t('Mehrere Skills gefunden – welcher?')}>
              <View className="overflow-hidden rounded-lg border border-border">
                {candidates.map((c, i) => (
                  <Pressable key={c.rel} onPress={() => setSubdir(c.rel)} className={cn('flex-row items-center gap-2 px-3 py-2', i > 0 && 'border-t border-border', subdir === c.rel && 'bg-primary/10')}>
                    <Text className="text-[13px] font-medium">{c.name}</Text><Text className="font-mono text-[11px] text-muted-foreground">{c.rel || '/'}</Text>
                  </Pressable>
                ))}
              </View>
            </Field>
          )}
        </View>
      )}
      {source === 'registry' && (
        <View className="gap-3">
          <View className="flex-row items-center gap-2">
            <Input value={q} onChangeText={setQ} placeholder={t('Registry durchsuchen …')} autoCapitalize="none" className="flex-1" onSubmitEditing={search} />
            <Button variant="outline" disabled={busy || !q.trim()} onPress={search}><Icon as={Search} size={14} /><Text>{t('Suchen')}</Text></Button>
          </View>
          {results && (results.length ? (
            <View className="overflow-hidden rounded-lg border border-border">
              {results.map((r, i) => (
                <Pressable key={r.id} onPress={() => setRegId(r.id)} className={cn('gap-0.5 px-3 py-2', i > 0 && 'border-t border-border', regId === r.id && 'bg-primary/10')}>
                  <View className="flex-row items-center gap-2"><Text className="text-[13px] font-medium">{r.name}</Text><Text className="text-[11px] text-muted-foreground">{r.source}</Text></View>
                  {!!r.description && <Text className="text-xs text-muted-foreground" numberOfLines={2}>{r.description}</Text>}
                </Pressable>
              ))}
            </View>
          ) : <Text className="text-sm text-muted-foreground">{t('Nichts gefunden.')}</Text>)}
          <Text className="text-xs text-muted-foreground">{t('Installiert über `hermes skills install` mit Hermes’ eigener Prüfung, dann in die gewählten Ziele kopiert.')}</Text>
        </View>
      )}
      <Field label={t('Ziele')}><TargetPicker targets={targets} value={pick} onChange={setPick} /></Field>
    </Panel>
  )
}
