// node --test (Node strips the types): the library's shared helpers (shared/library.ts): the SKILL.md
// check the editor runs while typing, the search, and the line diff of the sync preview.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lineDiff, matchesQuery, skillProblems } from '../../shared/library.ts'
import type { McpRow, SkillRow } from '../../shared/library.ts'

const md = (fm: string) => `---\n${fm}\n---\n\n# x\n`

test('skillProblems: frontmatter with name and description, the name matches the folder', () => {
  assert.deepEqual(skillProblems(md('name: pdf\ndescription: Read PDF files.'), 'pdf'), [])
  assert.deepEqual(skillProblems('# no frontmatter'), ['Frontmatter fehlt (--- name / description ---)'])
  assert.deepEqual(skillProblems(md('name: pdf')), ['Im Frontmatter fehlt description'])
  assert.deepEqual(skillProblems(md('description: x')), ['Im Frontmatter fehlt name'])
  assert.deepEqual(skillProblems(md('name: my skill\ndescription: x')), ['name: nur Buchstaben, Ziffern, - _ . (höchstens 64)'])
  assert.deepEqual(skillProblems(md('name: other\ndescription: x'), 'pdf'), ['name „other“ passt nicht zum Ordner „pdf“'])
  assert.deepEqual(skillProblems(md('name: "pdf"\ndescription: \'Quoted.\''), 'pdf'), [])
  // A translator gets the key and the values.
  assert.deepEqual(skillProblems(md('name: other\ndescription: x'), 'pdf', (k, v) => `${k}|${JSON.stringify(v ?? {})}`), ['name „{name}“ passt nicht zum Ordner „{folder}“|{"name":"other","folder":"pdf"}'])
})

test('matchesQuery: skills by name, description and category; servers by name, command or URL', () => {
  const skill = { kind: 'skill', name: 'brainstorming', description: 'Turns a vague idea into options', category: 'creative' } as SkillRow
  const mcp = { kind: 'mcp', name: 'github', summary: 'npx -y @modelcontextprotocol/server-github', transport: 'stdio' } as McpRow
  assert.ok(matchesQuery(skill, ''))
  assert.ok(matchesQuery(skill, 'BRAIN'))
  assert.ok(matchesQuery(skill, 'vague'))
  assert.ok(matchesQuery(skill, 'creative'))
  assert.ok(!matchesQuery(skill, 'pdf'))
  assert.ok(matchesQuery(mcp, 'server-github'))
  assert.ok(matchesQuery(mcp, 'stdio'))
})

test('lineDiff: changed lines with context and skipped runs', () => {
  const d = lineDiff('a\nb\nc\nd\ne\nf\ng', 'a\nb\nc\nD\ne\nf\ng', { context: 1 })
  assert.deepEqual(d.lines, ['@@', ' c', '-d', '+D', ' e', '@@'])
  assert.deepEqual(lineDiff('', 'x').lines, ['-', '+x'])
  assert.equal(lineDiff('same', 'same').added, 0)
})
