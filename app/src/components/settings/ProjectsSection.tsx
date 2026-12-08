// Settings → Agents: the Hermes profiles this backend can serve (ADR 0024, 0025). Each agent has its own soul,
// memory, skills and chats and belongs to one Bereich, whose agents work side by side. A new agent takes a
// name, an optional description and logo, and can start a guided chat that writes its SOUL.md.
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import * as ImagePicker from 'expo-image-picker'
import { Image } from 'expo-image'
import { ImagePlus, Info, Pencil } from 'lucide-react-native'
import { GENERAL_BEREICH, type ProjectProfile } from '@shared/labels'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon } from '@/components/ui/icon'
import { Badge } from '@/components/ui/badge'
import { Notice } from '@/components/ui/notice'
import { Switch } from '@/components/ui/switch'
import { Spinner } from '@/components/ui/spinner'
import { ProjectLogo } from '@/components/labels'
import { createProject, profileDetail, setProjectAvatar, toast, updateProject, useStore } from '@/lib/store'
import { showThread } from '@/lib/nav'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'
import { SettingRow, SettingsGroup } from './parts'

const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const MAX_LOGO = 2 * 1024 * 1024
const failed = (err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error')
/** "Client Work" → "client-work": the profile's name is its folder under ~/.hermes/profiles. */
const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+/, '').slice(0, 64)

/** A square logo from the library as a data URL (PNG, JPEG or WebP up to 2 MB); null when cancelled. */
async function pickLogo(): Promise<string | null> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.8, base64: true })
  const a = !r.canceled && r.assets[0]
  if (!a || !a.base64) return null
  const mime = a.mimeType && /^image\/(png|jpeg|webp)$/.test(a.mimeType) ? a.mimeType : 'image/jpeg'
  if (a.base64.length * 0.75 > MAX_LOGO) { toast(t('Das Logo ist größer als 2 MB.'), 'error'); return null }
  return `data:${mime};base64,${a.base64}`
}

function LogoButton({ onPick }: { onPick: (data: string) => void }) {
  return (
    <Button variant="outline" size="sm" onPress={async () => { const d = await pickLogo(); if (d) onPick(d) }} testID="project-logo-pick">
      <Icon as={ImagePlus} size={14} /><Text>{t('Logo wählen')}</Text>
    </Button>
  )
}

/** Which Bereich an agent belongs to: one chip per Bereich. */
function BereichPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const bereiche = useStore((s) => s.bereiche)
  if (!bereiche || bereiche.bereiche.length < 2) return null
  return (
    <View className="gap-1.5" testID="bereich-picker">
      <Text className="text-xs text-muted-foreground">{t('Bereich')}</Text>
      <View className="flex-row flex-wrap gap-1.5">
        {bereiche.bereiche.map((b) => (
          <Button key={b.id} variant={value === b.id ? 'secondary' : 'outline'} size="sm" onPress={() => onChange(b.id)} accessibilityState={{ selected: value === b.id }} testID={`bereich-pick-${b.id}`}>
            <Text>{b.id === GENERAL_BEREICH ? t('Allgemein') : b.name}</Text>
          </Button>
        ))}
      </View>
    </View>
  )
}

function ProjectEditor({ project, onDone }: { project: ProjectProfile; onDone: () => void }) {
  const [form, setForm] = useState<{ description: string; soul: string } | null>(null)
  const [bereich, setBereich] = useState(project.bereich || GENERAL_BEREICH)
  const [busy, setBusy] = useState(false)
  useEffect(() => { profileDetail(project.name).then((d) => setForm({ description: d.description, soul: d.soul }), (err) => { failed(err); onDone() }) }, [project.name])
  if (!form) return <View className="items-center py-4"><Spinner /></View>
  const save = async () => {
    setBusy(true)
    try {
      await updateProject(project.name, { ...form, ...(bereich !== (project.bereich || GENERAL_BEREICH) ? { bereich } : {}) })
      toast(t('Agent gespeichert'), 'success')
      onDone()
    } catch (err) { failed(err) } finally { setBusy(false) }
  }
  const logo = async (data: string | null) => { try { await setProjectAvatar(project.name, data) } catch (err) { failed(err) } }
  return (
    <View className="gap-3 px-4 py-3" testID={`project-editor-${project.name}`}>
      <View className="flex-row items-center gap-3">
        <ProjectLogo profile={project} size={40} />
        <LogoButton onPick={logo} />
        {project.hasAvatar && <Button variant="ghost" size="sm" onPress={() => logo(null)}><Text>{t('Logo entfernen')}</Text></Button>}
      </View>
      <Input value={form.description} onChangeText={(description) => setForm({ ...form, description })} placeholder={t('Beschreibung')} maxLength={500} testID="project-description" />
      <BereichPicker value={bereich} onChange={setBereich} />
      <Text className="text-xs text-muted-foreground">{t('SOUL.md: wer dieser Agent ist')}</Text>
      <Input value={form.soul} onChangeText={(soul) => setForm({ ...form, soul })} multiline textAlignVertical="top" className={cn('font-mono', D ? 'min-h-40 py-2 text-xs' : 'min-h-48 py-3 text-sm')} testID="project-soul" />
      <View className="flex-row justify-end gap-2">
        <Button variant="ghost" size="sm" onPress={onDone}><Text>{t('Abbrechen')}</Text></Button>
        <Button size="sm" disabled={busy} onPress={save} testID="project-save"><Text>{t('Speichern')}</Text></Button>
      </View>
    </View>
  )
}

function NewProject() {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [avatar, setAvatar] = useState<string | null>(null)
  const [setup, setSetup] = useState(true)
  const active = useStore((s) => s.bereiche?.active || GENERAL_BEREICH)
  const [bereich, setBereich] = useState('')
  const [busy, setBusy] = useState(false)
  const id = slug(name)
  const create = async () => {
    setBusy(true)
    try {
      const r = await createProject({ name: id, description: description.trim(), avatar, setup, bereich: bereich || active })
      toast(t('Agent {name} angelegt', { name: r.name }), 'success')
      setName(''); setDescription(''); setAvatar(null)
      if (r.sessionId) showThread(r.sessionId)
    } catch (err) { failed(err) } finally { setBusy(false) }
  }
  return (
    <SettingsGroup title={t('Neuer Agent')} description={t('Ein eigenes Hermes-Profil: eigene Persönlichkeit, Erinnerung, Skills und Chats.')} testID="project-new">
      <View className="gap-3 px-4 py-3">
        <Input value={name} onChangeText={setName} placeholder={t('Name, z. B. kunde-x')} autoCapitalize="none" autoCorrect={false} testID="project-name" />
        {!!name && id !== name && <Text className="text-xs text-muted-foreground">{t('Wird angelegt als {id}', { id: id || '…' })}</Text>}
        <Input value={description} onChangeText={setDescription} placeholder={t('Beschreibung (optional)')} maxLength={500} testID="project-new-description" />
        <View className="flex-row items-center gap-3">
          {avatar && <Image source={{ uri: avatar }} style={{ width: 32, height: 32, borderRadius: 8 }} testID="project-logo-preview" />}
          <LogoButton onPick={setAvatar} />
        </View>
        <BereichPicker value={bereich || active} onChange={setBereich} />
      </View>
      <SettingRow label={t('Geführte Einrichtung')} description={t('Hermes stellt ein paar Fragen und schreibt daraus die SOUL.md des Agenten.')}>
        <Switch value={setup} onValueChange={setSetup} accessibilityLabel={t('Geführte Einrichtung')} testID="project-setup" />
      </SettingRow>
      <View className="flex-row justify-end px-4 py-3">
        <Button size="sm" disabled={busy || !PROFILE_NAME.test(id)} onPress={create} testID="project-create"><Text>{t('Agent anlegen')}</Text></Button>
      </View>
    </SettingsGroup>
  )
}

export function ProjectsSection() {
  const profiles = useStore((s) => s.profiles)
  const bereiche = useStore((s) => s.bereiche)
  const bereichOf = (p: ProjectProfile) => bereiche?.bereiche.find((b) => b.id === (p.bereich || GENERAL_BEREICH))
  const [editing, setEditing] = useState<string | null>(null)
  if (!profiles) return <View className="items-center py-8"><Spinner /></View>
  return (
    <>
      {!profiles.supported && (
        <Notice icon={Info} title={t('Agenten braucht ein neueres Hermes')} testID="projects-unsupported">
          <Text className="text-sm text-muted-foreground">{t('Dieses Hermes-Gateway kennt keine Profile (profiles.*). Hermes UI arbeitet mit dem Agenten Default.')}</Text>
        </Notice>
      )}
      {profiles.profiles.length > 0 && <SettingsGroup title={t('Agenten')} description={t('Die Agenten des aktiven Bereichs laufen gemeinsam. Ein Bereichswechsel gilt für alle Geräte dieses Backends.')} testID="projects-list">
        {profiles.profiles.map((p) => editing === p.name ? <ProjectEditor key={p.name} project={p} onDone={() => setEditing(null)} /> : (
          <SettingRow key={p.name} testID={`project-row-${p.name}`}
            label={<View className="flex-row items-center gap-2"><ProjectLogo profile={p} size={D ? 20 : 24} /><Text className={cn('font-medium', D ? 'text-dense' : 'text-touch')}>{p.label || p.name}</Text>{p.isDefault && <Badge variant="muted" size="sm"><Text>{t('Start')}</Text></Badge>}</View>}
            description={p.description || undefined}>
            {profiles.supported && <Button variant="ghost" size="icon-sm" onPress={() => setEditing(p.name)} accessibilityLabel={t('Bearbeiten')} testID={`project-edit-${p.name}`}><Icon as={Pencil} size={14} /></Button>}
            {bereiche && <Badge variant={p.bereich === bereiche.active || (!p.bereich && bereiche.active === GENERAL_BEREICH) ? 'success' : 'muted'} testID={`project-bereich-${p.name}`}><Text>{bereichOf(p)?.id === GENERAL_BEREICH ? t('Allgemein') : bereichOf(p)?.name ?? t('Allgemein')}</Text></Badge>}
          </SettingRow>
        ))}
      </SettingsGroup>}
      {profiles.supported && <NewProject key={profiles.profiles.length} />}
    </>
  )
}
