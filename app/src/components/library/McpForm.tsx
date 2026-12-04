// Add or edit an MCP server: a form (stdio: command, args, env; http/sse: url, headers) or, when
// adding, a pasted config in Claude's `mcpServers` format (what most READMEs show; Hermes YAML and
// Codex TOML work too). Secret values are write-only: stored ones show as "set" and stay unless replaced.
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { Plus, X } from 'lucide-react-native'
import type { McpInput, McpTransport, McpView } from '@shared/library'
import { MASK } from '@shared/library'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Spinner } from '@/components/ui/spinner'
import { addMcp, errorText, rowOf, saveMcp, useLibrary } from '@/lib/library'
import { NO_TARGETS } from '@/lib/library'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { Field, Panel, TargetPicker, useWide } from './parts'
import { CodeInput } from './SkillEditor'

type Pair = { key: string; value: string; stored: boolean; clear?: boolean }
const PASTE_EXAMPLE = '{\n  "mcpServers": {\n    "time": {\n      "command": "uvx",\n      "args": ["mcp-server-time"]\n    }\n  }\n}'

/** Key/value rows; stored values are never shown: empty = keep, a new value replaces it. */
function Pairs({ rows, onChange, keyHint, testID }: { rows: Pair[]; onChange: (r: Pair[]) => void; keyHint: string; testID: string }) {
  const up = (i: number, p: Partial<Pair>) => onChange(rows.map((r, j) => (i === j ? { ...r, ...p } : r)))
  return (
    <View className="gap-1.5" testID={testID}>
      {rows.map((r, i) => (
        <View key={i} className="flex-row items-center gap-1.5">
          <Input value={r.key} onChangeText={(v) => up(i, { key: v })} placeholder={keyHint} autoCapitalize="characters" autoCorrect={false} className="w-[40%] font-mono" editable={!r.stored} />
          <Input
            value={r.value}
            onChangeText={(v) => up(i, { value: v, clear: false })}
            placeholder={r.stored ? (r.clear ? t('wird geleert') : t('gesetzt – leer lassen = unverändert')) : t('Wert')}
            secureTextEntry={!!r.value && !/^\$\{/.test(r.value)}
            autoCapitalize="none"
            autoCorrect={false}
            className="flex-1 font-mono"
          />
          <Pressable onPress={() => onChange(rows.filter((_, j) => j !== i))} hitSlop={6} accessibilityLabel={t('Entfernen')} className="h-8 w-8 items-center justify-center rounded-md web:hover:bg-muted"><Icon as={X} size={14} tone="muted-foreground" /></Pressable>
        </View>
      ))}
      <View className="flex-row"><Button size="sm" variant="ghost" onPress={() => onChange([...rows, { key: '', value: '', stored: false }])}><Icon as={Plus} size={13} /><Text>{t('Hinzufügen')}</Text></Button></View>
    </View>
  )
}

const pairsOf = (v: McpView['env']): Pair[] => v.map((r) => ({ key: r.key, value: r.ref ? `\${${r.ref}}` : '', stored: !r.ref }))
const toInput = (rows: Pair[]) => rows.filter((r) => r.key.trim()).map((r) => (r.stored && !r.value ? { key: r.key.trim() } : { key: r.key.trim(), value: r.value }))

export function McpForm({ name: editName, target: editTarget, onClose }: { name?: string; target?: string; onClose: () => void }) {
  const editing = !!editName
  const targets = useLibrary((s) => s.inv?.targets ?? NO_TARGETS)
  const wide = useWide()
  const v: McpView | undefined = editing ? (rowOf({ kind: 'mcp', name: editName! })?.copies as Record<string, McpView> | undefined)?.[editTarget!] : undefined
  const [mode, setMode] = useState<'form' | 'paste'>(editing ? 'form' : 'paste')
  const [name, setName] = useState(editName ?? '')
  const [transport, setTransport] = useState<McpTransport>(v?.transport ?? 'stdio')
  const [command, setCommand] = useState(v?.command ?? '')
  const [args, setArgs] = useState((v?.args ?? []).join('\n'))
  const [env, setEnv] = useState<Pair[]>(v ? pairsOf(v.env) : [])
  const [url, setUrl] = useState(v?.url ?? '')
  const [headers, setHeaders] = useState<Pair[]>(v ? pairsOf(v.headers) : [])
  const [paste, setPaste] = useState('')
  const [pick, setPick] = useState<string[]>(() => targets.filter((tg) => tg.enabled && tg.writable).map((tg) => tg.id))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const row = editing ? rowOf({ kind: 'mcp', name: editName! }) : null
  const others = row?.managed ? row.resolved.filter((id) => id !== editTarget) : []

  const input = (): McpInput => transport === 'stdio'
    ? { transport, command: command.trim(), args: args.split('\n').map((a) => a.trim()).filter(Boolean), env: toInput(env) }
    : { transport, url: url.trim(), headers: toInput(headers) }
  const nameOk = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)
  const can = !busy && (editing || pick.length > 0) && (mode === 'paste' ? !!paste.trim() : (editing || nameOk) && (transport === 'stdio' ? !!command.trim() : /^https?:\/\//.test(url.trim())))

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      if (editing) await saveMcp(editName!, editTarget!, input())
      else if (mode === 'paste') await addMcp({ paste, name: name.trim() || undefined, targets: pick })
      else await addMcp({ name: name.trim(), input: input(), targets: pick })
      onClose()
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }

  return (
    <Panel
      open
      onClose={onClose}
      width={wide ? 640 : undefined}
      testID="mcp-form"
      title={editing ? t('„{name}“ bearbeiten', { name: editName! }) : t('MCP-Server hinzufügen')}
      subtitle={editing
        ? t('Kopie in {target}', { target: targets.find((tg) => tg.id === editTarget)?.label ?? '' }) + (others.length ? ` · ${t('geht auch an {n} weitere Ziele', { n: others.length })}` : '')
        : t('Wird in jedem Ziel in dessen Format geschrieben: Hermes YAML, Claude JSON, Codex TOML.')}
      footer={
        <>
          {!!error && <Text className="mr-auto flex-1 text-xs text-destructive" numberOfLines={3} testID="mcp-error">{error}</Text>}
          <Button variant="outline" onPress={onClose}><Text>{t('Abbrechen')}</Text></Button>
          <Button disabled={!can} onPress={save} testID="mcp-save">{busy && <Spinner tone="primary-foreground" />}<Text>{editing ? t('Speichern') : t('Hinzufügen')}</Text></Button>
        </>
      }
    >
      {!editing && (
        <View className="flex-row"><Segmented value={mode} onChange={setMode} options={[{ id: 'paste', label: t('JSON einfügen'), testID: 'mcp-mode-paste' }, { id: 'form', label: t('Formular'), testID: 'mcp-mode-form' }]} /></View>
      )}
      {mode === 'paste' && !editing ? (
        <>
          <Field label={t('Konfiguration')} hint={t('Aus einer README: {"mcpServers": {…}}, ein einzelner Server-Eintrag, Hermes YAML oder Codex TOML. Mehrere Server auf einmal gehen auch.')}>
            <CodeInput testID="mcp-paste" value={paste} onChangeText={setPaste} placeholder={PASTE_EXAMPLE} minHeight={220} />
          </Field>
          <Field label={t('Name (nur für einen einzelnen Eintrag ohne Namen)')}><Input value={name} onChangeText={setName} placeholder="time" autoCapitalize="none" autoCorrect={false} /></Field>
        </>
      ) : (
        <>
          {!editing && <Field label={t('Name')}><Input testID="mcp-name" value={name} onChangeText={setName} placeholder="github" autoCapitalize="none" autoCorrect={false} /></Field>}
          <Field label={t('Transport')}>
            <View className="flex-row"><Segmented value={transport} onChange={setTransport} options={[{ id: 'stdio', label: t('Lokal (stdio)') }, { id: 'http', label: 'HTTP' }, { id: 'sse', label: 'SSE' }]} /></View>
          </Field>
          {transport === 'stdio' ? (
            <>
              <Field label={t('Befehl')}><Input testID="mcp-command" value={command} onChangeText={setCommand} placeholder="npx" autoCapitalize="none" autoCorrect={false} className="font-mono" /></Field>
              <Field label={t('Argumente')} hint={t('Eins pro Zeile.') + (args.includes(MASK) ? ` ${t('Maskierte Werte bleiben, solange du sie nicht änderst.')}` : '')}>
                <CodeInput value={args} onChangeText={setArgs} placeholder={'-y\n@modelcontextprotocol/server-github'} minHeight={90} />
              </Field>
              <Field label={t('Umgebung')} hint={t('Werte bleiben auf dem Server; {ref} verweist auf eine Variable.', { ref: '${VAR}' })}><Pairs testID="mcp-env" rows={env} onChange={setEnv} keyHint="API_KEY" /></Field>
            </>
          ) : (
            <>
              <Field label="URL"><Input testID="mcp-url" value={url} onChangeText={setUrl} placeholder="https://mcp.example.com/mcp" autoCapitalize="none" autoCorrect={false} className="font-mono" /></Field>
              <Field label={t('Header')} hint={t('Werte bleiben auf dem Server; {ref} verweist auf eine Variable.', { ref: '${VAR}' })}><Pairs testID="mcp-headers" rows={headers} onChange={setHeaders} keyHint="Authorization" /></Field>
            </>
          )}
        </>
      )}
      {!editing && <Field label={t('Ziele')}><TargetPicker targets={targets} value={pick} onChange={setPick} /></Field>}
      <Text className={cn('text-xs text-muted-foreground')}>{t('Änderungen gelten für neue Chats und neu gestartete Agents.')}</Text>
    </Panel>
  )
}
