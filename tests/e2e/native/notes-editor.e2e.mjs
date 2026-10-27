import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeOnboarding, invoke, invokeResult, navigate } from './helpers.mjs';
import { observeMenuOpening, menuBlurDifference, menuSeamDifference } from '../menu-optics.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const database = (operation, table, rest = {}) =>
  invoke('database_request', {
    pluginId: 'official.notes',
    operation,
    payload: { table, ...rest },
  });
let note;
async function current() {
  return (await database('select', 'documents', { where: { id: note.id } }))[0];
}
describe('block notes in real Windows WebView2 and SQLite', () => {
  before(async () => {
    await completeOnboarding();
    const parent = await database('insert', 'folders', { values: { name: '工作记录' } });
    const child = await database('insert', 'folders', {
      values: { name: '界面设计', parent_id: parent.id },
    });
    await invoke('setting_set', {
      key: 'ui.notes.sidebar',
      value: { expanded: [parent.id, child.id, '__ungrouped'], ratio: 65 },
    });
    note = await database('insert', 'documents', {
      values: {
        title: '原生段落编辑验证',
        folder_id: child.id,
        content: {
          format: 'islune.note',
          blocks: [
            {
              id: 'first',
              revision: 1,
              type: 'paragraph',
              attrs: {},
              inlines: [{ text: '第一段可以独立设置格式', marks: [] }],
              children: [],
            },
            {
              id: 'second',
              revision: 1,
              type: 'paragraph',
              attrs: {},
              inlines: [{ text: '第二段保留自己的修订号', marks: [] }],
              children: [],
            },
          ],
        },
      },
    });
    await navigate('/notes');
    await $('button[title="原生段落编辑验证"]').waitForDisplayed();
    await $('button[title="原生段落编辑验证"]').click();
    await $('.tiptap').waitForDisplayed();
  });
  it('persists paragraph formatting, bookmarks and read-only state through the normal IPC bridge', async () => {
    await $('.tiptap p[data-block-id="first"]').click();
    await browser.keys(['Home']);
    await browser.keys(['Shift', 'End']);
    await browser.keys(['NULL']);
    await $('button[aria-label="加粗"]').waitForDisplayed();
    await $('button[aria-label="加粗"]').click();
    await browser.waitUntil(
      async () =>
        (await current()).content.blocks[0].inlines.some((run) =>
          run.marks?.some((mark) => mark.type === 'bold'),
        ),
      { timeout: 10000 },
    );
    const saved = await current();
    assert.equal(saved.content.blocks[1].revision, 1);
    assert.equal(saved.content.blocks[0].revision, 2);
    await browser.keys(['Escape']);
    assert.equal(await $('button[data-note-block="first"]').isDisplayed(), false);
    await $('.tiptap [data-block-id="first"]').moveTo();
    await $('button[data-note-block="first"]').waitForDisplayed();
    assert.equal(await $('button[data-note-block="first"]').getText(), '');
    assert.equal(
      await $('button[data-note-block="first"] svg').getAttribute('class'),
      'lucide lucide-pilcrow',
    );
    await $('button[data-note-block="first"]').click();
    const menu = $('.floating-menu[aria-label="段落格式"]');
    await menu.waitForDisplayed();
    await $('button*=添加书签').moveTo();
    assert.equal(await $('button[data-note-block="first"]').isDisplayed(), true);
    assert.equal(await $('button[data-note-block="first"]').getAttribute('aria-expanded'), 'true');
    await $('.tiptap [data-block-id="second"]').moveTo();
    assert.equal(await $('button[data-note-block="first"]').isDisplayed(), true);
    assert.equal(await $('button[data-note-block="second"]').isDisplayed(), false);
    await browser.keys(['Escape']);
    await browser.waitUntil(
      async () => !(await $('button[data-note-block="first"]').isDisplayed()),
    );
    assert.equal(await $('button[data-note-block="second"]').isDisplayed(), true);
    await $('.tiptap [data-block-id="first"]').moveTo();
    await $('button[data-note-block="first"]').click();
    await menu.waitForDisplayed();
    assert.equal(
      await browser.execute(
        () =>
          document.querySelector(
            '.floating-menu[aria-label="段落格式"][data-state="open"] .floating-menu-interior',
          ).firstElementChild.className,
      ),
      'note-align',
    );
    await browser.waitUntil(
      async () =>
        (await $('.floating-menu-lens').getAttribute('data-glass-renderer')) === 'refractive',
    );
    const backdrop = await browser.execute(() => {
      const lens = document.querySelector('.floating-menu-lens');
      return {
        rim: lens.querySelectorAll('[data-glass-edge]').length,
        filters: document.querySelectorAll('[data-glass-definitions] feDisplacementMap').length,
      };
    });
    assert.ok(backdrop.filters > 0, 'the actual native menu must register refraction filters');
    await $('button*=添加书签').click();
    await browser.waitUntil(
      async () => (await current()).content.blocks[0].attrs.bookmarked === true,
    );
    assert.equal((await current()).content.blocks[0].revision, 2);
    await $('.tiptap [data-block-id="first"]').moveTo();
    await $('button[data-note-block="first"]').click();
    await $('button*=段落背景颜色').click();
    await $('button[aria-label="设置颜色 #fff3c4"]').click();
    await browser.waitUntil(
      async () => (await current()).content.blocks[0].attrs.backgroundColor === '#fff3c4',
    );
    assert.equal((await current()).content.blocks[0].revision, 3);
    await browser.keys(['Escape']);
    await $('button[aria-label="锁定笔记"]').click();
    await browser.waitUntil(async () => (await current()).locked === 1);
    assert.equal((await $$('.note-block-marker')).length, 0);
    assert.equal(await $('.tiptap').getAttribute('contenteditable'), 'false');
    assert.equal(
      await $('.tiptap')
        .getCSSProperty('caret-color')
        .then((p) => p.value),
      'rgba(0,0,0,0)',
    );
    await $('.tiptap p[data-block-id="first"]').click();
    await browser.keys('锁定后不能写入');
    assert.ok(!(await $('.tiptap').getText()).includes('锁定后不能写入'));
    const denied = await invokeResult('database_request', {
      pluginId: 'official.notes',
      operation: 'update',
      payload: { table: 'documents', where: { id: note.id }, values: { title: '禁止修改' } },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.failure.code, 'NOTE_LOCKED');
    const history = await database('select', 'block_revisions', {
      where: { document_id: note.id, block_id: 'first' },
      orderBy: 'revision',
    });
    assert.deepEqual(
      history.map((entry) => entry.revision),
      [1, 2, 3],
    );
    await browser.refresh();
    await $('.tiptap').waitForDisplayed();
    assert.equal(await $('.tiptap').getAttribute('contenteditable'), 'false');
    await mkdir(join(root, 'test-results/native'), { recursive: true });
    await browser.saveScreenshot(join(root, 'test-results/native/notes-locked.png'));
    await $('button[aria-label="解锁笔记"]').click();
    await browser.waitUntil(async () => (await current()).locked === 0);
    assert.equal(await $('.tiptap').getAttribute('contenteditable'), 'true');
    await $('.tiptap p[data-block-id="second"]').click();
    await browser.keys(['End']);
    await browser.keys(['Enter']);
    await browser.keys('解锁后新段落');
    await browser.waitUntil(async () => (await current()).content.blocks.length === 3);
    const unlocked = await current();
    assert.equal(new Set(unlocked.content.blocks.map((block) => block.id)).size, 3);
    assert.equal(unlocked.content.blocks[2].revision, 1);
  });
  it('renames inline, renders Chinese inline styles and keeps code markers visible', async () => {
    await $('button[aria-label="新建分组"]').click();
    const groupInput = $('input[aria-label="重命名分组"]');
    await groupInput.waitForDisplayed();
    await groupInput.click();
    await browser.keys(['Control', 'a']);
    await browser.keys(['NULL']);
    await browser.keys('原生子分组');
    await browser.keys(['Enter']);
    await browser.waitUntil(
      async () =>
        (await database('select', 'folders', { where: { name: '原生子分组' } })).length === 1,
    );
    const created = (await database('select', 'folders', { where: { name: '原生子分组' } }))[0];
    assert.equal(created.parent_id, (await current()).folder_id);
    await $('button[title="原生子分组"]').doubleClick();
    await groupInput.waitForDisplayed();
    await groupInput.click();
    await browser.keys(['Control', 'a']);
    await browser.keys(['NULL']);
    await browser.keys('原地分组');
    await browser.keys(['Enter']);
    await browser.waitUntil(
      async () =>
        (await database('select', 'folders', { where: { id: created.id } }))[0].name === '原地分组',
    );
    await $('button[title="原生段落编辑验证"]').doubleClick();
    await $('input[aria-label="重命名笔记"]').waitForDisplayed();
    await $('input[aria-label="重命名笔记"]').click();
    await browser.keys(['Control', 'a']);
    await browser.keys(['NULL']);
    await browser.keys('原地笔记');
    await browser.keys(['Enter']);
    await browser.waitUntil(async () => (await current()).title === '原地笔记');
    await browser.waitUntil(
      async () => (await $('input[aria-label="笔记标题"]').getValue()) === '原地笔记',
    );
    await $('input[aria-label="笔记标题"]').click();
    assert.equal(
      (await $('input[aria-label="笔记标题"]').getCSSProperty('outline-style')).value,
      'none',
    );
    const more = $('button[aria-label="笔记更多操作"]');
    await more.click();
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    await more.click();
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    await $('.tiptap p[data-block-id="first"]').click();
    await browser.keys(['Home']);
    await browser.keys(['Shift', 'End']);
    await browser.keys(['NULL']);
    await $('button[aria-label="斜体"]').waitForDisplayed();
    await $('button[aria-label="斜体"]').click();
    await $('button[aria-label="删除线"]').click();
    assert.equal((await $('.tiptap em').getCSSProperty('font-style')).value, 'italic');
    assert.equal(
      (await $('.tiptap s').getCSSProperty('text-decoration-line')).value,
      'line-through',
    );
    const toolbarWidth = await $('.note-inline-menu').getSize('width');
    await $('button[aria-label="文字颜色"]').click();
    const color = $('button[aria-label="设置颜色 #086ad8"]');
    await color.click();
    await browser.waitUntil(async () => (await color.getAttribute('aria-pressed')) === 'true');
    assert.equal((await color.getCSSProperty('outline-width')).value, '2px');
    assert.ok(Math.abs((await $('.note-inline-menu').getSize('width')) - toolbarWidth) < 1);
    await browser.saveScreenshot(join(root, 'test-results/native/note-color-panel.png'));
    await browser.keys(['Escape']);
    await $('button[aria-label="管理笔记：原地笔记"]').click();
    await $('button*=收藏笔记').click();
    await browser.waitUntil(async () => (await current()).favorite === 1);
    await $('button[aria-label="管理笔记：原地笔记"]').click();
    await $('button*=导出为 Markdown').waitForDisplayed();
    await browser.keys(['Escape']);
    await $('.tiptap [data-block-id="first"]').moveTo();
    await $('button[data-note-block="first"]').click();
    await $('button*=代码块').click();
    const marker = $('button[aria-label="段落格式：</>"]');
    await $('.tiptap pre').moveTo();
    await marker.waitForDisplayed();
    assert.equal(await marker.$('svg').getAttribute('class'), 'lucide lucide-code-xml');
    const markerBounds = await marker.getLocation();
    const preBounds = await $('.tiptap pre').getLocation();
    assert.ok(markerBounds.x < preBounds.x);
    await marker.click();
    await $('.floating-menu[aria-label="段落格式"]').waitForDisplayed();
    await browser.waitUntil(
      async () =>
        await browser.execute(
          () =>
            getComputedStyle(document.querySelector('.floating-menu-interior')).filter === 'none',
        ),
    );
    await browser.saveScreenshot(join(root, 'test-results/native/notes-code-menu.png'));
    await browser.keys(['Escape']);
  });
  it('persists long-press hierarchy moves and recycles a note from its context menu', async () => {
    await browser.releaseActions();
    const source = await browser.execute(() => {
      const rect = document
        .querySelector('.notes-tree button[title="原地笔记"]')
        .getBoundingClientRect();
      return {
        x: Math.round(rect.left + Math.min(55, rect.width / 2)),
        y: Math.round(rect.top + rect.height / 2),
      };
    });
    const ungrouped = await browser.execute(() => {
      const button = [...document.querySelectorAll('.notes-tree-link')].find(
        (element) => element.textContent === '未分组',
      );
      const rect = button.getBoundingClientRect();
      return { y: Math.round(rect.top + rect.height / 2) };
    });
    const rootGroup = await browser.execute(() => {
      const rect = document
        .querySelector('.notes-tree button[title="工作记录"]')
        .getBoundingClientRect();
      window.noteDragParents = [];
      const observer = new MutationObserver(() => {
        const parent = document
          .querySelector('.notes-drop-indicator')
          ?.getAttribute('data-drop-parent');
        if (parent !== undefined) window.noteDragParents.push(parent);
      });
      observer.observe(document.querySelector('.notes-tree'), {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-drop-parent'],
      });
      window.noteDragObserver = observer;
      return { y: Math.round(rect.top + rect.height / 2) };
    });
    const id = 'notes-long-press';
    await browser.performActions([
      {
        type: 'pointer',
        id,
        parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', duration: 80, origin: 'viewport', x: source.x, y: source.y },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 380 },
          { type: 'pointerMove', duration: 200, origin: 'viewport', x: source.x, y: ungrouped.y },
          { type: 'pause', duration: 250 },
          {
            type: 'pointerMove',
            duration: 200,
            origin: 'viewport',
            x: source.x + 20,
            y: rootGroup.y,
          },
          { type: 'pause', duration: 250 },
        ],
      },
    ]);
    await $('.notes-drag-overlay').waitForDisplayed();
    assert.ok((await browser.execute(() => window.noteDragParents)).includes(''));
    await browser.execute(() => window.noteDragObserver.disconnect());
    const parent = (await database('select', 'folders', { where: { name: '工作记录' } }))[0];
    assert.equal(await $('.notes-drop-indicator').getAttribute('data-drop-parent'), parent.id);
    await browser.saveScreenshot(join(root, 'test-results/native/notes-drag.png'));
    await browser.performActions([
      {
        type: 'pointer',
        id,
        parameters: { pointerType: 'mouse' },
        actions: [{ type: 'pointerUp', button: 0 }],
      },
    ]);
    await browser.releaseActions();
    await browser.waitUntil(async () => (await current()).folder_id === parent.id);
    await $('button[aria-label="管理笔记：原地笔记"]').click();
    await $('button*=移入回收站').click();
    await browser.waitUntil(async () => {
      const rows = await database('select', 'documents', {
        where: { id: note.id },
        includeDeleted: true,
      });
      return !!rows[0]?.deleted_at;
    });
    await $('button[aria-label="文档视图与回收站"]').click();
    await $('button[role="menuitemcheckbox"]*=回收站').click();
    await $('button[title="原地笔记"]').waitForDisplayed();
    await $('button[title="原地笔记"]').click();
    await $('button*=从回收站恢复').click();
    await browser.waitUntil(async () => (await current()).deleted_at === null);
  });
  it('keeps the real backdrop blurred during the glass opening animation', async () => {
    await $('button[aria-label="管理分组：工作记录"]').waitForExist();
    await browser.execute(observeMenuOpening);
    try {
      await $('button[aria-label="管理分组：工作记录"]').click();
      const sample = await browser.execute(() => window.menuOpticsReady);
      assert.ok(sample.opacity > 0 && sample.opacity < 1);
      assert.notEqual(sample.transform, 'none');
      assert.equal(sample.background, 'rgba(255, 255, 255, 0.7)');
      assert.ok(sample.refraction.length > 0 && sample.refraction[0] > 0);
      assert.equal(
        new Set(sample.refraction).size,
        1,
        'The menu RGB samples must have no dispersion',
      );
      assert.ok(sample.filter.includes('blur(4px)'));
      await browser.waitUntil(
        async () =>
          (await $('.floating-menu-lens').getAttribute('data-glass-renderer')) === 'refractive',
      );
      const soft = await browser.takeScreenshot();
      await browser.execute(() =>
        document
          .querySelector('.floating-menu-lens')
          .style.setProperty('--dialog-backdrop-blur', '0px'),
      );
      await browser.execute(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const sharp = await browser.takeScreenshot();
      assert.equal(
        await browser.execute(() =>
          Number(getComputedStyle(document.querySelector('.floating-menu-lens')).opacity),
        ),
        sample.opacity,
      );
      const difference = await browser.execute(menuBlurDifference, { soft, sharp, ...sample });
      assert.ok(difference > 3, `Opening backdrop blur must alter actual pixels: ${difference}`);
      const evidence = join(root, 'test-results/native');
      await writeFile(join(evidence, 'menu-opening-blur.png'), Buffer.from(soft, 'base64'));
      await writeFile(join(evidence, 'menu-opening-sharp.png'), Buffer.from(sharp, 'base64'));
      await writeFile(
        join(evidence, 'menu-opening-blur.json'),
        JSON.stringify({ ...sample, difference }, null, 2),
      );
      await browser.execute(() => {
        const lens = document.querySelector('.floating-menu-lens');
        for (const animation of lens.getAnimations()) animation.finish();
        lens.style.setProperty('--dialog-backdrop-blur', '4px');
        document.querySelector('[data-menu-optics-backdrop]').style.background = '#718da9';
      });
      await browser.waitUntil(
        async () =>
          await browser.execute(() =>
            (() => {
              const lens = document.querySelector(
                '.floating-menu[data-state="open"] .floating-menu-lens',
              );
              const rect = lens.getBoundingClientRect();
              return (
                Math.abs(rect.width - lens.offsetWidth) < 0.1 &&
                Math.abs(rect.height - lens.offsetHeight) < 0.1
              );
            })(),
          ),
      );
      const surface = await browser.execute(() => {
        const lens = document.querySelector('.floating-menu-lens');
        const { x, y, width, height } = lens.getBoundingClientRect();
        return {
          bounds: { x, y, width, height },
          viewportWidth: innerWidth,
          tiles: lens.querySelectorAll('[data-glass-tile]').length,
        };
      });
      assert.equal(surface.tiles, 0);
      const uniform = await browser.takeScreenshot();
      const seam = await browser.execute(menuSeamDifference, { source: uniform, ...surface });
      assert.ok(seam < 1, `The former rim/center join must be continuous: ${seam}`);
      await writeFile(join(evidence, 'menu-uniform-surface.png'), Buffer.from(uniform, 'base64'));
      await writeFile(
        join(evidence, 'menu-seams.json'),
        JSON.stringify({ ...surface, seam }, null, 2),
      );
    } finally {
      await browser.keys(['Escape']);
      await browser.execute(() => document.querySelector('[data-menu-optics-backdrop]')?.remove());
    }
  });
});
