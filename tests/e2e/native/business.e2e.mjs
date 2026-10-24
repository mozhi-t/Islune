import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeOnboarding, invoke, navigate } from './helpers.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const marker = `native-business-${Date.now()}`;
const button = (name) =>
  $(`//div[@role="toolbar"]//button[@aria-label="${name}" or normalize-space(.)="${name}"]`);
const dialogButton = (name) => $(`//div[@role="dialog"]//button[normalize-space(.)="${name}"]`);
const field = (name, tag = 'input') =>
  $(`//div[@role="dialog"]//label[./span[normalize-space(.)="${name}"]]//${tag}`);
const records = (pluginId, table, where = {}, extra = {}) =>
  invoke('database_request', {
    pluginId,
    operation: 'select',
    payload: { table, where, ...extra },
  });
async function persisted(pluginId, table, where, predicate = () => true) {
  let result;
  await browser.waitUntil(
    async () => {
      const rows = await records(pluginId, table, where);
      result = rows[0];
      return rows.length === 1 && predicate(result);
    },
    {
      timeout: 20000,
      interval: 250,
      timeoutMsg: `Expected a persisted ${table} record through real Core IPC`,
    },
  );
  return result;
}
async function screenshot(name) {
  await mkdir(join(root, 'test-results/native'), { recursive: true });
  await browser.saveScreenshot(join(root, 'test-results/native', `${name}.png`));
}
async function settleModal() {
  await browser.waitUntil(async () =>
    browser.execute(() =>
      [...document.querySelectorAll('[data-islune-dialog][data-state="open"]')].every(
        (element) => element.dataset.dialogPhase === 'open',
      ),
    ),
  );
  await browser.execute(async () => {
    const animations = document
      .getAnimations()
      .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.all(animations.map((animation) => animation.finished.catch(() => {})));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}
async function closeDialog() {
  await $('[role="dialog"]').waitForDisplayed({ reverse: true });
}
const bookmarksDialog = () => $('//div[@role="dialog"][.//h2[normalize-space(.)="我的收藏"]]');
async function openBookmarks() {
  if (!(await bookmarksDialog().isDisplayed())) await $('[aria-label="收藏入口"]').click();
  await bookmarksDialog().waitForDisplayed();
  await settleModal();
}
async function closeBookmarkEditor() {
  await $(
    '//div[@role="dialog"][.//h2[normalize-space(.)="收藏当前页面" or normalize-space(.)="编辑收藏"]]',
  ).waitForDisplayed({ reverse: true });
}
async function closeBookmarks() {
  await bookmarksDialog().$('[aria-label="关闭"]').click();
  await bookmarksDialog().waitForDisplayed({ reverse: true });
}
async function movePointer(element, dx, dy, id) {
  element = await element;
  await element.scrollIntoView({ block: 'center', inline: 'nearest' });
  const rect = await browser.execute((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  }, element);
  const x = Math.round(rect.x + Math.min(rect.width / 2, 80));
  const y = Math.round(rect.y + rect.height / 2);
  await browser.performActions([
    {
      type: 'pointer',
      id,
      parameters: { pointerType: 'mouse' },
      actions: [
        { type: 'pointerMove', duration: 100, origin: 'viewport', x, y },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        ...[0.25, 0.5, 0.75, 1].map((fraction) => ({
          type: 'pointerMove',
          duration: 160,
          origin: 'viewport',
          x: Math.round(x + dx * fraction),
          y: Math.round(y + dy * fraction),
        })),
        { type: 'pointerUp', button: 0 },
      ],
    },
  ]);
  await browser.releaseActions();
}

describe('official application UI backed by real SQLite', () => {
  before(async () => {
    await completeOnboarding();
    await invoke('setting_set', { key: 'notifications.preferences', value: { enabled: false } });
  });

  it('saves a Dashboard edit across restart and preserves disabled-plugin placeholders', async () => {
    await navigate('/');
    await (await $$('.widget'))[0].waitForDisplayed();
    const before = await $$('.widget').length;
    await button('编辑主页').click();
    await (await $$('[aria-label="复制组件"]'))[0].click();
    await browser.waitUntil(async () => (await $$('.widget')).length === before + 1);
    await button('保存布局').click();
    await button('编辑主页').waitForDisplayed();
    const copied = await invoke('dashboard_load');
    assert.ok(
      Object.values(copied).some((layout) => Array.isArray(layout) && layout.length === before + 1),
    );
    const breakpoint = Object.keys(copied).find(
      (key) => Array.isArray(copied[key]) && copied[key].length === before + 1,
    );
    const originalWidget = copied[breakpoint][0];
    await button('编辑主页').click();
    await browser.execute(() => {
      window.__isluneDashboardFrames = { active: true, previous: null, intervals: [] };
      const sample = (now) => {
        const observation = window.__isluneDashboardFrames;
        if (!observation.active) return;
        if (observation.previous !== null) observation.intervals.push(now - observation.previous);
        observation.previous = now;
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    const heading = (await $$('.widget-drag'))[0];
    await movePointer(heading, 190, 96, 'native-dashboard-drag');
    await button('保存布局').click();
    await button('编辑主页').waitForDisplayed();
    const dragged = (await invoke('dashboard_load'))[breakpoint].find(
      (widget) => widget.instanceId === originalWidget.instanceId,
    );
    assert.notDeepEqual(
      [dragged.x, dragged.y],
      [originalWidget.x, originalWidget.y],
      'Actual pointer dragging must change a persisted grid position',
    );
    await button('编辑主页').click();
    const resizedWidget = (await $$('.widget'))[0];
    await resizedWidget.moveTo();
    const handle = resizedWidget.$('.react-resizable-handle-se');
    await handle.waitForDisplayed();
    await movePointer(handle, 100, 48, 'native-dashboard-resize');
    const frameIntervals = await browser.execute(() => {
      window.__isluneDashboardFrames.active = false;
      return window.__isluneDashboardFrames.intervals;
    });
    await button('保存布局').click();
    await button('编辑主页').waitForDisplayed();
    const saved = await invoke('dashboard_load');
    const changedWidget = saved[breakpoint].find(
      (widget) => widget.instanceId === originalWidget.instanceId,
    );
    assert.notDeepEqual(
      [changedWidget.w, changedWidget.h],
      [originalWidget.w, originalWidget.h],
      'Actual resize-handle input must change the persisted dimensions',
    );
    const sorted = [...frameIntervals].sort((left, right) => left - right);
    await mkdir(join(root, 'test-results/native'), { recursive: true });
    await writeFile(
      join(root, 'test-results/native/performance-dashboard-motion.json'),
      JSON.stringify(
        {
          observedAt: new Date().toISOString(),
          testDataDirectory: process.env.ISLUNE_DATA_DIR,
          dashboardMotion: {
            sampleCount: sorted.length,
            medianFrameIntervalMs: sorted[Math.floor(sorted.length / 2)] ?? null,
            p95FrameIntervalMs: sorted[Math.floor(sorted.length * 0.95)] ?? null,
            maxFrameIntervalMs: sorted.at(-1) ?? null,
            frameIntervalsMs: frameIntervals,
            before: originalWidget,
            after: changedWidget,
          },
          scope:
            'Debug build under WebDriver pointer actions. rAF intervals span real Dashboard drag and resize plus automation/scroll overhead; concurrent Release compilation may add CPU pressure. Observation only, without an FPS threshold or a controlled idle/cold-start claim.',
        },
        null,
        2,
      ),
    );
    await screenshot('dashboard-real-drag-resize');
    await browser.reloadSession();
    await completeOnboarding();
    await navigate('/');
    await browser.waitUntil(async () => (await $$('.widget')).length === before + 1);
    assert.deepEqual(await invoke('dashboard_load'), saved);
    try {
      await navigate('/plugins');
      const toggle = await $('[role="switch"][aria-label="启用碎片想法"]');
      assert.equal(await toggle.isSelected(), true);
      await toggle.click();
      await browser.waitUntil(
        async () =>
          !(await invoke('plugin_list')).find((plugin) => plugin.id === 'official.ideas').enabled,
      );
      await navigate('/');
      await $(
        '//div[contains(@class,"widget-empty")][contains(.,"插件已停用")]',
      ).waitForDisplayed();
      assert.equal((await $$('.widget')).length, before + 1);
      assert.deepEqual(
        await invoke('dashboard_load'),
        saved,
        'Disabling a provider must preserve every layout position and instance',
      );
      await screenshot('dashboard-persisted-disabled-placeholder');
    } finally {
      await invoke('plugin_enable', { id: 'official.ideas', enabled: true });
      await browser.refresh();
      await completeOnboarding();
    }
  });

  it('autosaves Tiptap input, persists a resource bookmark and round-trips Markdown image assets', async () => {
    await navigate('/notes');
    await button('新建笔记').click();
    const title = `${marker}-note`;
    const body = `${marker} Tiptap auto save 中文内容`;
    await $('[aria-label="笔记标题"]').waitForEnabled();
    await $('[aria-label="笔记标题"]').setValue(title);
    const editor = $('.tiptap[contenteditable="true"]');
    await editor.waitForDisplayed();
    await editor.click();
    await browser.keys(body);
    let note = await persisted('official.notes', 'documents', { title }, (row) =>
      row.plain_text.includes(body),
    );
    assert.ok(note.version > 1);
    const notePath = `/notes?id=${encodeURIComponent(note.id)}`;
    await openBookmarks();
    await $('[aria-label="收藏当前页面"]').click();
    await settleModal();
    await $('[aria-label="收藏名称"]').setValue(`${marker}-bookmark`);
    await dialogButton('保存收藏').click();
    await closeBookmarkEditor();
    await closeBookmarks();
    assert.ok(
      (await invoke('setting_get', { key: 'ui.bookmarks' })).some(
        (entry) => entry.path === notePath,
      ),
    );
    await navigate('/ideas');
    await openBookmarks();
    await $(`[aria-label="打开收藏：${marker}-bookmark"]`).click();
    await bookmarksDialog().waitForDisplayed({ reverse: true });
    await $('[aria-label="笔记标题"]').waitForDisplayed();
    assert.equal(await $('[aria-label="笔记标题"]').getValue(), title);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=',
      'base64',
    );
    const attachment = await invoke('service_request', {
      pluginId: 'official.notes',
      operation: 'attachments.create',
      payload: {
        name: 'note-image.png',
        dataUrl: `data:image/png;base64,${png.toString('base64')}`,
      },
    });
    note = await persisted('official.notes', 'documents', { id: note.id });
    await invoke('database_request', {
      pluginId: 'official.notes',
      operation: 'update',
      payload: {
        table: 'documents',
        where: { id: note.id },
        expectedVersion: note.version,
        values: {
          content: {
            type: 'doc',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: body }] },
              {
                type: 'image',
                attrs: {
                  attachmentId: attachment.id,
                  src: `islune://attachment/${attachment.id}`,
                  alt: 'native image',
                },
              },
            ],
          },
          plain_text: body,
        },
      },
    });
    const preview = $(`figure[data-attachment-id="${attachment.id}"] img`);
    await preview.waitForDisplayed();
    assert.equal(
      await preview.getAttribute('src').then((src) => src.startsWith('data:image/png;base64,')),
      true,
    );
    const info = await invoke('data_info');
    const directory = await mkdtemp(join(info.dataDirectory, 'markdown-e2e-'));
    const path = join(directory, '含 空格的笔记.md');
    await invoke('note_export', {
      path,
      content: `# ${title}\n\n${body}\n\n![native image](islune://attachment/${attachment.id})\n`,
      attachmentIds: [attachment.id],
    });
    const markdown = await readFile(path, 'utf8');
    assert.ok(markdown.includes(body));
    assert.ok(!markdown.includes('islune://attachment/'));
    const files = await readdir(join(directory, '含 空格的笔记.assets'));
    assert.equal(files.length, 1);
    assert.deepEqual(await readFile(join(directory, '含 空格的笔记.assets', files[0])), png);
    const imported = await invoke('note_import', { path });
    assert.equal(imported.importedImages, 1);
    assert.equal(imported.warnings.length, 0);
    assert.equal(imported.attachmentIds.length, 1);
    const importedImage = await invoke('attachment_read', {
      pluginId: 'official.notes',
      id: imported.attachmentIds[0],
    });
    assert.equal(importedImage.dataUrl.split(',')[1], png.toString('base64'));
    await screenshot('notes-real-tiptap-image');
    await browser.reloadSession();
    await completeOnboarding();
    await openBookmarks();
    await $(`[aria-label="打开收藏：${marker}-bookmark"]`).click();
    await bookmarksDialog().waitForDisplayed({ reverse: true });
    await preview.waitForDisplayed();
    assert.equal(await $('[aria-label="笔记标题"]').getValue(), title);
    await openBookmarks();
    await $(`[aria-label="重命名收藏：${marker}-bookmark"]`).click();
    await settleModal();
    await $('[aria-label="收藏名称"]').setValue(`${marker}-renamed`);
    await dialogButton('保存收藏').click();
    await closeBookmarkEditor();
    await $(`[aria-label="移除收藏：${marker}-renamed"]`).click();
    await browser.waitUntil(
      async () =>
        !(await invoke('setting_get', { key: 'ui.bookmarks' })).some(
          (entry) => entry.path === notePath,
        ),
    );
    assert.equal(
      (await records('official.notes', 'documents', { id: note.id }))[0].plain_text,
      body,
      'Removing a bookmark must retain its note',
    );
    await closeBookmarks();
  });

  it('creates a calendar event and task through forms and persists task completion', async () => {
    await navigate('/calendar');
    await button('新建日程').click();
    await settleModal();
    const eventTitle = `${marker}-event`;
    await field('名称').setValue(eventTitle);
    await field('时区').setValue('Asia/Shanghai');
    await field('提醒', 'select').selectByAttribute('value', '-1');
    await $('[aria-label="自定义重复规则"]').setValue('FREQ=MONTHLY;COUNT=3');
    await dialogButton('保存').click();
    await closeDialog();
    const event = await persisted('official.calendar', 'events', { title: eventTitle });
    assert.equal(event.timezone, 'Asia/Shanghai');
    assert.equal(event.recurrence.rrule, 'FREQ=MONTHLY;COUNT=3');
    assert.equal(event.reminder_minutes, -1);
    await $(
      `//button[contains(@class,"calendar-event")][contains(.,"${eventTitle}")]`,
    ).waitForDisplayed();
    await button('新建任务').click();
    await settleModal();
    const taskTitle = `${marker}-task`;
    await field('名称').setValue(taskTitle);
    await field('优先级', 'select').selectByAttribute('value', '2');
    await field('提醒', 'select').selectByAttribute('value', '-1');
    await dialogButton('保存').click();
    await closeDialog();
    const task = await persisted('official.calendar', 'tasks', { title: taskTitle });
    assert.equal(task.priority, 2);
    await $(
      `//div[contains(@class,"calendar-task")][.//strong[normalize-space(.)="${taskTitle}"]]//button[@aria-label="完成任务"]`,
    ).click();
    await persisted('official.calendar', 'tasks', { id: task.id }, (row) => row.completed === 1);
    await $('[aria-label="任务筛选"]').selectByAttribute('value', 'completed');
    await $(`//strong[normalize-space(.)="${taskTitle}"]`).waitForDisplayed();
    await screenshot('calendar-real-event-completed-task');
    await browser.reloadSession();
    await completeOnboarding();
    await navigate('/calendar');
    assert.equal(
      (await records('official.calendar', 'events', { id: event.id }))[0].title,
      eventTitle,
    );
    await $('[aria-label="任务筛选"]').selectByAttribute('value', 'completed');
    await $(`//strong[normalize-space(.)="${taskTitle}"]`).waitForDisplayed();
  });

  it('creates and edits a subscription, records exact minor-unit payment and soft deletes it', async () => {
    await navigate('/subscriptions');
    const name = `${marker}-subscription`;
    await button('添加订阅').click();
    await settleModal();
    await field('服务名称').setValue(name);
    await field('费用').setValue('12.34');
    await field('分类').setValue('native acceptance');
    await settleModal();
    await screenshot('subscriptions-glass-form');
    await dialogButton('保存订阅').click();
    await closeDialog();
    let service = await persisted('official.subscriptions', 'services', { name });
    assert.equal(service.price_minor, 1234);
    assert.equal(service.currency, 'CNY');
    await $(`[aria-label="编辑${name}"]`).click();
    await settleModal();
    await field('费用').setValue('19.99');
    await dialogButton('保存订阅').click();
    await closeDialog();
    service = await persisted(
      'official.subscriptions',
      'services',
      { id: service.id },
      (row) => row.price_minor === 1999,
    );
    await $(`[aria-label="记录${name}付款"]`).click();
    await settleModal();
    await field('金额（CNY）').setValue('4.56');
    await dialogButton('确认付款').click();
    await closeDialog();
    const payment = await persisted('official.subscriptions', 'payments', {
      service_id: service.id,
    });
    assert.equal(payment.amount_minor, 456);
    assert.equal(payment.currency, 'CNY');
    await screenshot('subscriptions-real-payment');
    await browser.reloadSession();
    await completeOnboarding();
    await navigate('/subscriptions');
    const row = $(`//tr[.//strong[normalize-space(.)="${name}"]]`);
    await row.waitForDisplayed();
    await row.$('[aria-label="付款历史"]').click();
    await settleModal();
    assert.match(await $('[role="dialog"]').getText(), /4\.56/);
    await $('[role="dialog"] [aria-label="关闭"]').click();
    await closeDialog();
    await row.$('[aria-label="删除订阅"]').click();
    const confirmation = $('//div[@role="dialog"][.//h2[normalize-space(.)="删除订阅？"]]');
    await confirmation.waitForDisplayed();
    assert.equal(await browser.isAlertOpen(), false, 'Deletion uses the in-app glass dialog');
    await settleModal();
    await screenshot('subscriptions-glass-delete-confirmation');
    await confirmation.$('//button[normalize-space(.)="取消"]').click();
    await confirmation.waitForDisplayed({ reverse: true });
    assert.equal(
      (await records('official.subscriptions', 'services', { id: service.id })).length,
      1,
      'Cancelling the confirmation must retain the subscription',
    );
    assert.equal(
      (await records('official.subscriptions', 'payments', { id: payment.id }))[0].amount_minor,
      456,
      'Cancelling must not change existing payments',
    );
    await row.$('[aria-label="删除订阅"]').click();
    await confirmation.waitForDisplayed();
    await settleModal();
    await confirmation.$('//button[normalize-space(.)="移入回收站"]').click();
    await confirmation.waitForDisplayed({ reverse: true });
    await browser.waitUntil(
      async () =>
        (await records('official.subscriptions', 'services', { id: service.id })).length === 0,
    );
    const deleted = await records(
      'official.subscriptions',
      'services',
      { id: service.id },
      { includeDeleted: true },
    );
    assert.ok(deleted[0].deleted_at);
    assert.equal(
      (await records('official.subscriptions', 'payments', { id: payment.id }))[0].amount_minor,
      456,
    );
  });

  it('draws an Excalidraw rectangle and reloads the saved scene from SQLite after restart', async () => {
    await navigate('/whiteboard');
    await button('新建白板').click();
    const name = `${marker}-board`;
    await $('[aria-label="白板名称"]').waitForEnabled();
    await $('[aria-label="白板名称"]').setValue(name);
    const canvas = $('.excalidraw canvas.interactive');
    await canvas.waitForDisplayed();
    // Exercise the third-party modal through its own visible help control.
    await $('.excalidraw button.help-icon[aria-label="帮助"]').click();
    const help = $('.excalidraw .HelpDialog .Modal__content');
    await help.waitForDisplayed();
    await browser.waitUntil(async () => (await help.getAttribute('data-dialog-phase')) === 'open');
    const helpLens = help.$(':scope > .dialog-lens');
    await browser.waitUntil(
      async () => (await helpLens.getAttribute('data-glass-renderer')) === 'tiled',
    );
    const material = await browser.execute(
      (element) => {
        const style = getComputedStyle(element);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        context.fillStyle = style.backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return {
          radius: parseFloat(style.borderRadius),
          alpha: context.getImageData(0, 0, 1, 1).data[3],
          filters: [...element.querySelectorAll('*')]
            .map((child) => getComputedStyle(child).backdropFilter)
            .filter((value) => /url\(/.test(value)),
          tileCount: [...element.querySelectorAll('[data-glass-tile]')].filter((tile) => {
            const rect = tile.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          }).length,
        };
      },
      await helpLens,
    );
    assert.ok(material.radius >= 36);
    assert.ok(material.alpha > 0 && material.alpha < 255);
    assert.ok(material.tileCount > 0);
    assert.equal(
      material.filters.length,
      material.tileCount,
      'Every active rim output has a real optical filter',
    );
    await settleModal();
    await screenshot('whiteboard-glass-help-dialog');
    await browser.keys('Escape');
    await help.waitForDisplayed({ reverse: true });
    await canvas.click();
    await browser.keys('r');
    const box = { ...(await canvas.getLocation()), ...(await canvas.getSize()) };
    const x = Math.round(box.x + box.width * 0.5);
    const y = Math.round(box.y + box.height * 0.45);
    await browser.performActions([
      {
        type: 'pointer',
        id: 'native-board-mouse',
        parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', duration: 100, origin: 'viewport', x, y },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', duration: 450, origin: 'viewport', x: x + 130, y: y + 75 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ]);
    await browser.releaseActions();
    await $('.whiteboard-editor-toolbar').$('//button[normalize-space(.)="保存"]').click();
    const saved = await persisted('official.whiteboard', 'boards', { title: name }, (row) =>
      row.elements.some((element) => element.type === 'rectangle' && !element.isDeleted),
    );
    const rectangle = saved.elements.find(
      (element) => element.type === 'rectangle' && !element.isDeleted,
    );
    assert.ok(rectangle.width > 100 && rectangle.height > 50);
    await screenshot('whiteboard-real-rectangle');
    await browser.reloadSession();
    await completeOnboarding();
    await navigate('/whiteboard');
    await $(
      `//button[contains(@class,"whiteboard-card-open")][.//strong[normalize-space(.)="${name}"]]`,
    ).click();
    await $('[aria-label="白板名称"]').waitForEnabled();
    assert.equal(await $('[aria-label="白板名称"]').getValue(), name);
    await canvas.waitForDisplayed();
    const restored = await persisted('official.whiteboard', 'boards', { id: saved.id });
    assert.deepEqual(restored.elements, saved.elements);
    assert.equal((await invoke('data_integrity')).ok, true);
    await screenshot('whiteboard-reopened-scene');
  });
});
