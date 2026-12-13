import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { invoke, navigate, switchToOtherWindow, waitForMain } from './helpers.mjs';
const pluginId = 'official.task-list';
const service = (op, payload = {}) =>
  invoke('service_request', { pluginId, operation: `taskList.${op}`, payload });
const button = (name) => $(`//button[@aria-label="${name}" or normalize-space(.)="${name}"]`);
const rows = () =>
  invoke('database_request', { pluginId, operation: 'select', payload: { table: 'tasks' } });

describe('Task List real native storage and notification delivery', () => {
  before(async () => {
    await waitForMain();
    await mkdir('test-results/native', { recursive: true });
    await browser.saveScreenshot('test-results/native/task-list-initial.png');
    await invoke('setting_set', { key: 'onboarding.completed', value: true });
    await browser.refresh();
    await $('.sidebar').waitForDisplayed();
    await invoke('setting_set', {
      key: 'notifications.preferences',
      value: { enabled: true, doNotDisturb: false, channel: 'application' },
    });
    await navigate('/task-list');
  });
  it('creates through the sheet, edits inline, completes and reverses deletion', async () => {
    await button('新建任务').click();
    await $('[role="dialog"]').waitForDisplayed();
    await $('textarea[required]').setValue('原生任务清单验收');
    await button('保存任务').click();
    await $('[role="dialog"]').waitForDisplayed({ reverse: true });
    let row;
    await browser.waitUntil(async () => {
      row = (await rows()).find((r) => r.title === '原生任务清单验收');
      return !!row;
    });
    assert.equal(row.due_date, null);
    assert.equal(row.notify_enabled, 0);
    await $(`#task-${row.id} .task-checkbox`).click();
    await button('撤回').waitForDisplayed();
    await button('撤回').click();
    await browser.waitUntil(
      async () => (await rows()).find((r) => r.id === row.id)?.completed === 0,
    );
    row = (await rows()).find((r) => r.id === row.id);
    const deleted = await service('trash', { id: row.id, expectedVersion: row.version });
    await service('undo', { id: row.id, kind: 'delete', expectedVersion: deleted.version });
    assert.equal((await rows()).find((r) => r.id === row.id).title, '原生任务清单验收');
    await browser.reloadSession();
    await $('.sidebar').waitForDisplayed();
    await navigate('/task-list');
    assert.ok((await rows()).some((r) => r.title === '原生任务清单验收'));
    assert.equal((await $$('.task-list-row.is-focused')).length, 0);
    await browser.saveScreenshot(join('test-results/native', 'task-list-native.png'));
  });
  it('shows a persistent desktop reminder while the main window is minimized', async () => {
    const now = new Date();
    const date = now.toISOString().slice(0, 10),
      time = now.toISOString().slice(11, 16);
    const task = await service('save', {
      values: {
        title: '任务清单测试提醒',
        due_date: date,
        due_time: time,
        timezone: 'UTC',
        notify_enabled: 1,
        reminder_offsets: [0],
      },
    });
    const main = await browser.getWindowHandle();
    await browser.minimizeWindow();
    let notification;
    try {
      await browser.waitUntil(
        async () => {
          notification = (await invoke('notification_list')).find(
            (n) => n.resourceRef?.resourceId === task.id,
          );
          return !!notification;
        },
        { timeout: 40000, interval: 500 },
      );
      await switchToOtherWindow(
        main,
        () => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'notification-popup',
      );
      const reminder = $('.notification-popup-card');
      await reminder.waitForDisplayed();
      assert.match(await reminder.getText(), /任务清单测试提醒/);
      await browser.pause(7500);
      assert.equal(await reminder.isDisplayed(), true);
      await browser.saveScreenshot(join('test-results/native', 'task-list-native-reminder.png'));
      await button('查看任务').click();
    } finally {
      await browser.switchToWindow(main);
      await browser.maximizeWindow();
    }
    assert.equal(notification.persistentInApp, true);
    await browser.waitUntil(async () => (await browser.getUrl()).includes(`id=${task.id}`));
    assert.equal(
      (await invoke('notification_list')).find((n) => n.id === notification.id)?.read,
      true,
    );
    await service('complete', { id: task.id, completed: true });
  });
});
