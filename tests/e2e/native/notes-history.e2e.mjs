import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeOnboarding, invoke, invokeResult, navigate } from './helpers.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const database = (operation, table, rest = {}) =>
  invoke('database_request', {
    pluginId: 'official.notes',
    operation,
    payload: { table, ...rest },
  });
const history = (operation, payload) =>
  invoke('database_request', { pluginId: 'official.notes', operation, payload });
const block = (id, text) => ({
  id,
  revision: 1,
  type: 'paragraph',
  attrs: {},
  inlines: [{ text, marks: [] }],
  children: [],
});
let note, baseline;
const current = async () => (await database('select', 'documents', { where: { id: note.id } }))[0];
describe('content history in Windows WebView2 with real SQLite', () => {
  before(async () => {
    await completeOnboarding();
    const folder = await database('insert', 'folders', { values: { name: '历史记录验证' } });
    await invoke('setting_set', {
      key: 'ui.notes.sidebar',
      value: { expanded: [folder.id, '__ungrouped'], ratio: 65 },
    });
    note = await database('insert', 'documents', {
      values: {
        title: '历史记录原生验证',
        folder_id: folder.id,
        content: {
          format: 'islune.note',
          blocks: [block('first', '原来的正文'), block('second', '保留第二段')],
        },
      },
    });
    baseline = (await history('notes.history', { documentId: note.id })).items[0];
    note = await database('update', 'documents', {
      where: { id: note.id },
      expectedVersion: note.version,
      values: {
        content: {
          format: 'islune.note',
          blocks: [
            block('first', '修改后的正文'),
            block('second', '保留第二段'),
            block('added', '新加的一段'),
          ],
        },
      },
    });
    const bookmarked = structuredClone(note.content);
    bookmarked.blocks[0].attrs.bookmarked = true;
    note = await database('update', 'documents', {
      where: { id: note.id },
      expectedVersion: note.version,
      values: { title: '保留当前标题', tags: ['保留标签'], favorite: 1, content: bookmarked },
    });
    await navigate('/notes');
    await $('button[title="保留当前标题"]').waitForClickable();
    await $('button[title="保留当前标题"]').click();
    await $('button[aria-label="查看历史记录"]').waitForClickable();
  });
  it('previews single-save insertions and deletions with an animated expandable event list', async () => {
    await $('button[aria-label="查看历史记录"]').click();
    await $('.notes-history').waitForDisplayed();
    await $('.notes-history-session-row > .button').click();
    await $('.notes-history-event:first-child').waitForDisplayed();
    await $$('.notes-history-event').then((events) => events[0].click());
    await $('[data-history-inline="delete"]').waitForDisplayed();
    assert.match(await $('.notes-history-paper').getText(), /修改后/);
    assert.equal(await $('.notes-history-paper .tiptap').getAttribute('contenteditable'), 'false');
    assert.equal(await browser.execute(() => document.querySelector('.notes-editor').inert), true);
    await $('button[aria-label="下一处更改"]').click();
    await $('.is-history-focus').waitForDisplayed();
    const evidence = join(root, 'test-results/native/notes-history');
    await mkdir(evidence, { recursive: true });
    await browser.saveScreenshot(join(evidence, 'history-diff.png'));
  });
  it('restores the whole body only, advances paragraph revisions and immediately records the restore', async () => {
    const rows = await $$('.notes-history-event');
    await rows[rows.length - 1].click(); // creation baseline
    await browser.waitUntil(async () =>
      (await $('.notes-history-context').getText()).includes('创建笔记'),
    );
    await $('.notes-history-sidebar-heading .button').click();
    await browser.waitUntil(async () => (await current()).plain_text === '原来的正文\n保留第二段');
    await browser.waitUntil(async () =>
      (await $('.notes-history-sidebar-heading .button').getText()).includes('已还原'),
    );
    const restored = await current();
    assert.equal(restored.title, '保留当前标题');
    assert.deepEqual(restored.tags, ['保留标签']);
    assert.equal(restored.folder_id, note.folder_id);
    assert.equal(restored.favorite, 1);
    assert.equal(restored.content.blocks[0].attrs.bookmarked, true);
    assert.equal(restored.content.blocks[0].revision, 3);
    assert.equal(restored.content.blocks[1].revision, 1);
    const timeline = await history('notes.history', { documentId: note.id });
    assert.equal(timeline.items.length, 3);
    assert.equal(timeline.items[0].operation, 'restore');
    const detail = await history('notes.historyDetail', {
      documentId: note.id,
      revisionId: timeline.items[0].id,
    });
    assert.equal(detail.source_revision_id, baseline.id);
    assert.deepEqual(detail.result_content, restored.content);
    await browser.waitUntil(async () =>
      (await $('.notes-history-events').getText()).includes('还原内容'),
    );
    const evidence = join(root, 'test-results/native/notes-history');
    await writeFile(
      join(evidence, 'restore-evidence.json'),
      JSON.stringify({ restored, timeline }, null, 2),
    );
    await browser.saveScreenshot(join(evidence, 'history-restored.png'));
    await $('.notes-history-topbar > .button').click();
    await $('.notes-history').waitForExist({ reverse: true });
    assert.equal(
      (await $('.notes-editor .tiptap').getText()).replace(/\s+/g, ' '),
      '原来的正文 保留第二段',
    );
  });
  it('keeps history readable when locked and enforces the lock through the ordinary IPC bridge', async () => {
    await $('button[aria-label="锁定笔记"]').click();
    await $('button[aria-label="解锁笔记"]').waitForDisplayed();
    await $('button[aria-label="查看历史记录"]').click();
    await $('.notes-history-paper').waitForDisplayed();
    assert.equal(await $('.notes-history-sidebar-heading .button').isEnabled(), false);
    const stored = await current();
    const rejected = await invokeResult('database_request', {
      pluginId: 'official.notes',
      operation: 'notes.restoreHistory',
      payload: { documentId: note.id, revisionId: baseline.id, expectedVersion: stored.version },
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.failure.code, 'NOTE_LOCKED');
    await browser.keys(['Escape']);
    await $('.notes-history').waitForExist({ reverse: true });
    assert.equal(await $('.notes-editor .tiptap').getAttribute('contenteditable'), 'false');
  });
});
