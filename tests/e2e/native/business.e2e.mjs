import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeOnboarding, invoke, navigate } from './helpers.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const marker = `native-business-${Date.now()}`;
const button = (name) =>
  $(`//div[@role="toolbar"]//button[@aria-label="${name}" or normalize-space(.)="${name}"]`);
const dialogButton = (name) => $(`//*[@role="dialog"]//button[normalize-space(.)="${name}"]`);
const field = (name, tag = 'input') =>
  $(
    `//*[@role="dialog"]//div[contains(concat(" ",normalize-space(@class)," ")," field ")][./label[normalize-space(.)="${name}"]]//${tag}`,
  );
async function selectValue(control, value) {
  const trigger = await browser.execute(
    (element) => (element.closest('.islune-select') ?? element).querySelector('button'),
    await control,
  );
  await $(trigger).click();
  await $(`[role="option"][data-key="${value}"]`).click();
}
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
    await (await $$('.widget'))[0].click({ button: 'right' });
    await $('//*[@role="menuitem" and contains(.,"复制组件")]').click();
    await browser.waitUntil(async () => (await $$('.widget')).length === before + 1);
    await button('收起主页操作').click();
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
    const heading = (await $$('.widget'))[0];
    await movePointer(heading, 0, 160, 'native-dashboard-drag');
    await button('收起主页操作').click();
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
    const handle = resizedWidget.$('[data-corner=se]');
    await handle.waitForDisplayed();
    await movePointer(handle, -80, 0, 'native-dashboard-resize');
    const frameIntervals = await browser.execute(() => {
      window.__isluneDashboardFrames.active = false;
      return window.__isluneDashboardFrames.intervals;
    });
    await button('收起主页操作').click();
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
    // The debug host can have built-in database schemas without signed plugin views.
    // Exercise an actual disabled provider on either installation.
    const disabled = structuredClone(saved);
    const target =
      disabled[breakpoint].find((w) => w.pluginId === 'official.fragments') ??
      disabled[breakpoint][0];
    Object.assign(target, { pluginId: 'official.fragments', widgetId: 'recent-fragments' });
    try {
      await invoke('dashboard_save', { layouts: disabled });
      await invoke('plugin_enable', { id: 'official.fragments', enabled: false });
      await browser.refresh();
      await completeOnboarding();
      await $(
        '//div[contains(@class,"widget-empty")][contains(.,"插件已停用")]',
      ).waitForDisplayed();
      assert.equal((await $$('.widget')).length, before + 1);
      assert.deepEqual(
        await invoke('dashboard_load'),
        disabled,
        'Disabling a provider must preserve every layout position and instance',
      );
      await screenshot('dashboard-persisted-disabled-placeholder');
    } finally {
      await invoke('dashboard_save', { layouts: saved });
      await invoke('plugin_enable', { id: 'official.fragments', enabled: true });
      await browser.refresh();
      await completeOnboarding();
    }
  });

  it('autosaves Tiptap input, preserves legacy bookmarks and round-trips Markdown image assets', async () => {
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
    const legacy = [{ path: notePath, title }];
    await invoke('setting_set', { key: 'ui.bookmarks', value: legacy });
    const openNote = () =>
      browser.execute((path) => {
        history.pushState(null, '', path);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, notePath);
    await navigate('/fragments');
    await openNote();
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
    assert.deepEqual(await invoke('setting_get', { key: 'ui.bookmarks' }), legacy);
    assert.equal(await $('[aria-label="收藏入口"]').isExisting(), false);
    await openNote();
    await preview.waitForDisplayed();
    assert.equal(await $('[aria-label="笔记标题"]').getValue(), title);
    assert.equal(
      (await records('official.notes', 'documents', { id: note.id }))[0].plain_text,
      body,
    );
  });

  it('creates a task through the sheet and persists completion and deletion undo', async () => {
    const taskButton = (name) =>
      $(`//button[@aria-label="${name}" or normalize-space(.)="${name}"]`);
    await navigate('/task-list');
    await taskButton('新建任务').click();
    await $('[role="dialog"]').waitForDisplayed();
    const taskTitle = `${marker}-task`;
    await field('任务描述', 'textarea').setValue(taskTitle);
    await taskButton('保存任务').click();
    const task = await persisted('official.task-list', 'tasks', { title: taskTitle });
    assert.equal(task.due_date, null);
    assert.equal(task.notify_enabled, 0);
    await $(`#task-${task.id} .task-checkbox`).click();
    await persisted('official.task-list', 'tasks', { id: task.id }, (row) => row.completed === 1);
    await taskButton('撤回').click();
    await persisted('official.task-list', 'tasks', { id: task.id }, (row) => row.completed === 0);
    await $(`[aria-label="${taskTitle}更多操作"]`).click();
    await $('[role="menuitem"]').waitForDisplayed();
    await $(`//button[@role="menuitem"][normalize-space(.)="删除"]`).click();
    await taskButton('回收站').click();
    await $(`#task-${task.id}`).waitForDisplayed();
    await $(`[aria-label="还原 ${taskTitle}"]`).click();
    await browser.reloadSession();
    await completeOnboarding();
    await navigate('/task-list');
    assert.equal(
      (await records('official.task-list', 'tasks', { id: task.id }))[0].title,
      taskTitle,
    );
    await screenshot('task-list-real-task-restored');
  });

  it('manages subscriptions in a bottom sheet and preserves legacy payments', async () => {
    const pluginId = 'official.subscriptions';
    const name = `Netflix ${marker}`;
    const frame = async (action) => {
      const surface = $(
        'main .plugin-surface:not([hidden]) iframe[title="订阅管理"][data-ready="true"]',
      );
      await surface.waitForExist({ timeout: 15000 });
      await browser.switchFrame(await surface);
      try {
        await action();
      } finally {
        await browser.switchFrame(null);
      }
    };
    const waitForSheet = async () => {
      await browser.waitUntil(() =>
        browser.execute(() => {
          const sheet = document.querySelector('[data-slot="sheet-dialog"]');
          return !!sheet && Math.abs(sheet.getBoundingClientRect().bottom - window.innerHeight) < 1;
        }),
      );
      await settleModal();
    };
    const replaceValue = async (input, value) => {
      await input.waitForDisplayed();
      await input.click();
      await browser.keys(['Control', 'a']);
      await browser.keys(['NULL']);
      await browser.keys(value);
      await browser.keys('Tab');
      assert.equal(await input.getValue(), value);
    };
    const changeAmount = async (amount) => {
      const field = $('//*[@data-slot="number-field"][.//label[normalize-space(.)="费用"]]//input');
      await replaceValue(field, amount);
      await dialogButton('保存订阅').click();
      await $('[data-slot="sheet-dialog"]').waitForExist({ reverse: true });
    };
    await navigate('/subscriptions');
    await frame(async () => {
      await button('添加订阅').waitForClickable();
      await button('添加订阅').click();
      await waitForSheet();
      await dialogButton('Netflix').click();
      await settleModal();
      await replaceValue(field('服务名称'), name);
      await settleModal();
      await screenshot('subscriptions-form');
      await changeAmount('12.34');
    });
    const service = await persisted(pluginId, 'services', { name });
    assert.equal(service.price_minor, 1234);
    assert.equal(service.currency, 'CNY');
    assert.equal(service.auto_renew, 0);
    assert.equal(service.category, '视频娱乐');
    // A legacy record can still exist after upgrading. The new UI leaves it alone.
    await invoke('database_request', {
      pluginId,
      operation: 'insert',
      payload: {
        table: 'payments',
        values: {
          service_id: service.id,
          amount_minor: 456,
          currency: 'CNY',
          paid_at: '2026-01-01',
        },
      },
    });
    const payment = await persisted(pluginId, 'payments', { service_id: service.id });
    await frame(async () => {
      await $(`[aria-label="编辑${name}"]`).click();
      await waitForSheet();
      await changeAmount('19.99');
    });
    await persisted(pluginId, 'services', { id: service.id }, (row) => row.price_minor === 1999);
    await browser.reloadSession();
    await completeOnboarding();
    await navigate('/subscriptions');
    const remove = async (cancel) => {
      await frame(async () => {
        const card = $(`article[aria-label="${name}"]`);
        await card.waitForDisplayed();
        assert.match(await card.getText(), /19\.99/);
        assert.equal(await $('[aria-label="付款历史"]').isExisting(), false);
        await card.$(`[aria-label="${name}更多操作"]`).click();
        await $('//*[@role="menuitem"][normalize-space(.)="删除订阅"]').click();
        const confirmation = $('//*[@role="dialog"][.//h2[normalize-space(.)="删除订阅？"]]');
        await confirmation.waitForDisplayed();
        assert.equal(await browser.isAlertOpen(), false);
        await settleModal();
        if (cancel) await screenshot('subscriptions-delete-confirmation');
        await dialogButton(cancel ? '取消' : '移入回收站').click();
        await confirmation.waitForExist({ reverse: true });
      });
    };
    await remove(true);
    assert.equal((await records(pluginId, 'services', { id: service.id })).length, 1);
    await remove(false);
    await browser.waitUntil(
      async () => (await records(pluginId, 'services', { id: service.id })).length === 0,
    );
    const deleted = await records(
      pluginId,
      'services',
      { id: service.id },
      { includeDeleted: true },
    );
    assert.ok(deleted[0].deleted_at);
    assert.equal((await records(pluginId, 'payments', { id: payment.id }))[0].amount_minor, 456);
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
    assert.equal(
      await help.getCSSProperty('background-color').then((style) => style.parsed.hex),
      '#ffffff',
    );
    await settleModal();
    await screenshot('whiteboard-solid-help-dialog');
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
