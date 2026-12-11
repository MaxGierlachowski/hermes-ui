// Example plugin: a three-column board kept in its own storage, no external I/O. It uses every detail
// section and the approval flow of an external action, and is the plugin host's test fixture
// (server/test/plugins.test.mjs). Shown only with HERMES_UI_PLUGINS_DEV=on and in the app's demo.
import { definePlugin, boardView, detailView, PluginError } from '../../src/plugins/api.mjs';

const TEXT = {
  en: { todo: 'To do', doing: 'Doing', done: 'Done', reset: 'Reset', notes: 'Notes', noNotes: 'No notes yet.', facts: 'Facts', column: 'Column', revision: 'Revision', draft: 'Text to publish', feedback: 'Note', addNote: 'Add note', markDone: 'Mark done', publish: 'Publish', published: 'Published', crash: 'Crash (test)', notify: 'Push (not granted)', inbox: 'Inbox entry', chat: 'Open as chat', publishOff: 'Publishing is switched off in the settings.' },
  de: { todo: 'Offen', doing: 'In Arbeit', done: 'Fertig', reset: 'Zurücksetzen', notes: 'Notizen', noNotes: 'Noch keine Notizen.', facts: 'Fakten', column: 'Spalte', revision: 'Revision', draft: 'Text zum Veröffentlichen', feedback: 'Notiz', addNote: 'Notiz hinzufügen', markDone: 'Erledigt', publish: 'Veröffentlichen', published: 'Veröffentlicht', crash: 'Absturz (Test)', notify: 'Push (nicht erlaubt)', inbox: 'Inbox-Eintrag', chat: 'Als Chat öffnen', publishOff: 'Veröffentlichen ist in den Einstellungen aus.' },
};
const tx = (lang) => TEXT[lang] || TEXT.en;
const COLUMNS = ['todo', 'doing', 'done'];

function seed(n) {
  const titles = ['Water the plants', 'Write the weekly note', 'Tidy the downloads folder', 'Plan the trip', 'Read one chapter'];
  return Array.from({ length: n }, (_, i) => ({
    id: `item-${i + 1}`, title: titles[i % titles.length], column: COLUMNS[i % 2], notes: [], rev: 1, published: false,
    draft: { to: 'team@example.com', cc: '', subject: titles[i % titles.length], body: `About "${titles[i % titles.length]}".` },
    at: 1767225600 + i * 3600,
  }));
}

async function items(ctx) {
  const list = await ctx.storage.get('items');
  if (Array.isArray(list)) return list;
  const fresh = seed(ctx.settings().limit);
  await ctx.storage.set('items', fresh);
  return fresh;
}
async function update(ctx, id, fn) {
  const list = await items(ctx);
  const it = list.find((x) => x.id === id);
  if (!it) throw new PluginError('item not found', 404);
  fn(it);
  it.rev += 1;
  await ctx.storage.set('items', list);
  return it;
}
async function find(ctx, id) {
  const it = (await items(ctx)).find((x) => x.id === id);
  if (!it) throw new PluginError('item not found', 404);
  return it;
}

export default definePlugin({
  async start(ctx) {
    await items(ctx);
    if (ctx.settings().failTimer) ctx.after(50, () => { throw new Error('scheduled boom'); });
  },

  async board(ctx, { lang }) {
    const s = ctx.settings();
    if (s.failBoard) throw new Error('board boom');
    const t = tx(lang);
    const list = await items(ctx);
    return boardView({
      columns: COLUMNS.map((id) => ({ id, label: t[id], tone: id === 'done' ? 'success' : id === 'doing' ? 'info' : 'default' })),
      cards: list.map((it) => ({
        id: it.id, column: it.column, title: it.title, subtitle: `${s.greeting} · rev ${it.rev}`, preview: it.notes.at(-1) || '',
        badges: [...(it.published ? [{ label: t.published, tone: 'success' }] : []), ...s.tags.map((label) => ({ label }))], time: it.at, unread: it.rev === 1 && it.column === 'todo',
      })),
      moves: { todo: '*', doing: '*', done: ['todo', 'doing'] },
      actions: [{ action: 'reset', label: t.reset, style: 'secondary', effect: 'internal' }],
    });
  },

  async detail(ctx, { item, lang }) {
    const t = tx(lang);
    const it = await find(ctx, item);
    const allow = ctx.settings().allowPublish;
    return detailView({
      id: it.id, title: it.title, subtitle: ctx.settings().greeting, column: it.column, revision: String(it.rev),
      sections: [
        { type: 'markdown', title: t.notes, text: it.notes.length ? it.notes.map((n) => `- ${n}`).join('\n') : `_${t.noNotes}_` },
        { type: 'facts', title: t.facts, items: [{ label: t.column, value: t[it.column] }, { label: t.revision, value: String(it.rev) }] },
        { type: 'checklist', items: [{ id: 'done', title: t.markDone, button: { action: 'done', label: t.markDone, effect: 'internal', disabled: it.column === 'done' } }] },
        { type: 'draft', id: 'draft', title: t.draft, value: it.draft, editable: !it.published },
        { type: 'feedback', id: 'note', title: t.feedback, placeholder: '…', button: { action: 'note', label: t.addNote, effect: 'internal' } },
        { type: 'buttons', buttons: [
          ...(allow ? [{ action: 'publish', label: t.publish, style: 'primary', effect: 'external', disabled: it.published }] : []),
          { action: 'inbox', label: t.inbox, style: 'secondary', effect: 'internal' },
          { action: 'chat', label: t.chat, style: 'ghost', effect: 'internal' },
        ] },
        ...(allow ? [] : [{ type: 'status', state: 'info', text: t.publishOff }]),
        { type: 'future-section', text: 'An unknown section type: clients show a placeholder.' },
      ],
    });
  },

  async move(ctx, { item, to }) {
    if (!COLUMNS.includes(to)) throw new PluginError(`unknown column ${to}`);
    await update(ctx, item, (it) => { it.column = to; });
  },

  actions: {
    done: { effect: 'internal', async run(ctx, { item }) { await update(ctx, item, (it) => { it.column = 'done'; }); return { message: 'Done' }; } },
    note: {
      effect: 'internal',
      async run(ctx, { item, input }) {
        const text = String(input.note || '').trim();
        if (!text) throw new PluginError('the note is empty');
        await update(ctx, item, (it) => { it.notes.push(text.slice(0, 500)); });
      },
    },
    publish: {
      effect: 'external',
      async prepare(ctx, { item, input }) {
        if (!ctx.settings().allowPublish) throw new PluginError('publishing is switched off', 403);
        const it = await find(ctx, item);
        if (it.published) throw new PluginError('already published', 409);
        const draft = { ...it.draft, ...(input.draft && typeof input.draft === 'object' ? input.draft : {}) };
        return { summary: `Publish "${draft.subject}" to ${draft.to}`, details: draft.body, revision: it.rev, content: draft };
      },
      async run(ctx, { item, prepared }) {
        await update(ctx, item, (it) => { it.published = true; it.draft = prepared.content; it.column = 'done'; });
        return { message: 'Published' };
      },
    },
    // A prefilled chat in New Task: Hermes runs it only when the user sends it. One per item: while it exists
    // (started or not), the button opens it again.
    chat: {
      effect: 'internal',
      async run(ctx, { item }) {
        const it = await find(ctx, item);
        const open = it.chat && (await ctx.hermes.findChat(it.chat));
        if (open) return { chat: open };
        const chat = await ctx.hermes.chat({ title: it.title, text: `About "${it.title}":\n\n${it.notes.join('\n')}` });
        await update(ctx, item, (x) => { x.chat = chat.sessionId; });
        return { chat };
      },
    },
    inbox: { effect: 'internal', async run(ctx, { item }) { const it = await find(ctx, item); await ctx.inbox.add({ title: `Example: ${it.title}`, text: 'An entry from the example plugin.', item }); } },
    // Test hooks: a crash must stay the plugin's, a capability it did not ask for is refused.
    crash: { effect: 'internal', async run() { throw new Error('boom'); } },
    notify: { effect: 'internal', async run(ctx) { await ctx.push.notify({ title: 'not allowed' }); } },
  },

  tabActions: {
    reset: { effect: 'internal', async run(ctx) { await ctx.storage.set('items', seed(ctx.settings().limit)); return { message: 'Reset' }; } },
  },
});
