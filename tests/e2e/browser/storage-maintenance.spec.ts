import { expect, test, type Page } from '@playwright/test';

interface TestStatus {
  kind: 'move' | 'reset';
  step: string;
  percent: number | null;
  phase: string;
  seconds: number | null;
  reduceMotion: boolean;
}

interface MaintenanceFixture {
  storageTest: {
    status: TestStatus;
    calls: string[];
    close: () => void;
  };
}

async function mockNative(
  page: Page,
  label: 'main' | 'storage-maintenance',
  initialStatus: Partial<TestStatus> = {},
) {
  await page.addInitScript(
    ({ label, initialStatus }) => {
      const callbacks = new Map<number, (value: unknown) => void>();
      const events = new Map<number, string>();
      const status: TestStatus = {
        kind: 'move',
        step: '数据准备中',
        percent: null,
        phase: 'working',
        seconds: null,
        reduceMotion: true,
        ...initialStatus,
      };
      const calls: string[] = [];
      const previewKey = 'ui.developer.previewTransitions';
      const emit = (event: string, payload: unknown) => {
        for (const [id, registered] of events) {
          if (registered === event) callbacks.get(id)?.({ event, id, payload });
        }
      };
      const close = () => emit('storage-exit-warning', { kind: status.kind, step: status.step });
      Object.assign(window, {
        isTauri: true,
        storageTest: { status, calls, close },
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label }, currentWebview: { label } },
          transformCallback(callback: (value: unknown) => void) {
            const id = callbacks.size + 1;
            callbacks.set(id, callback);
            return id;
          },
          async invoke(
            command: string,
            args: {
              event?: string;
              handler?: number;
              eventId?: number;
              restart?: boolean;
              key?: string;
              value?: boolean;
              preview?: boolean;
              completionVisible?: boolean;
            },
          ) {
            switch (command) {
              case 'plugin:event|listen':
                events.set(args.handler!, args.event!);
                return args.handler;
              case 'plugin:event|unlisten':
                events.delete(args.eventId!);
                return;
              case 'plugin:window|close':
                return close();
              case 'data_info':
                return { dataDirectory: 'C:\\Islune\\data' };
              case 'plugin_list':
                return [];
              case 'setting_get':
                if (args.key === previewKey) return localStorage.getItem(previewKey) === 'true';
                return args.key === 'onboarding.completed' ? true : null;
              case 'setting_set':
                if (args.key === previewKey) localStorage.setItem(previewKey, String(args.value));
                return;
              case 'storage_prepare':
                return {
                  token: 'test-token',
                  preview: localStorage.getItem(previewKey) === 'true',
                };
              case 'storage_choose_destination':
                return 'D:\\Islune';
              case 'storage_begin':
                calls.push(args.preview ? 'preview' : 'begin');
                return new ArrayBuffer(0);
              case 'storage_maintenance_status':
                if (args.completionVisible && status.phase === 'done') {
                  status.seconds ??= 15;
                  calls.push('completion-visible');
                }
                return { ...status };
              case 'storage_maintenance_frame':
                return new ArrayBuffer(0);
              case 'storage_maintenance_ready':
                if (label === 'main') calls.push('unexpected-maintenance-ready');
                return;
              case 'storage_maintenance_finish':
                calls.push(args.restart ? 'restart' : 'exit');
                return;
              default:
                return null;
            }
          },
        },
      });
    },
    { label, initialStatus },
  );
}

test('developer settings keep storage previews in the main window', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockNative(page, 'main');
  await page.clock.install();
  await page.goto('/settings?section=about');
  await page.getByRole('button', { name: '进入开发者选项' }).click();
  await expect(page.getByRole('heading', { name: /关于.*开发者选项/ })).toBeVisible();
  const toggle = page.getByRole('switch', { name: '仅预演设置动效' });
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeEnabled();
  await toggle.press('Space');
  await expect(toggle).toBeChecked();
  await page.reload();
  await expect(toggle).toBeChecked();
  await page.getByRole('link', { name: '关于', exact: true }).click();
  await expect(page.getByRole('button', { name: '进入开发者选项' })).toBeVisible();
  const search = page.getByRole('combobox', { name: '搜索设置' });
  await search.fill('仅预演设置动效');
  await page.getByRole('option', { name: '仅预演设置动效' }).click();
  await expect(toggle).toBeFocused();
  await page.getByRole('button', { name: '数据管理', exact: true }).click();

  await page.getByRole('button', { name: '更改目录', exact: true }).click();
  let confirmation = page.getByRole('alertdialog');
  await expect(confirmation.getByText('动效预演', { exact: true })).toBeVisible();
  await confirmation.getByRole('button', { name: '选择文件夹' }).click();
  await expect(confirmation.getByText('D:\\Islune')).toBeVisible();
  await page.clock.fastForward(5_100);
  await confirmation.getByRole('button', { name: '确认迁移', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '数据维护动画预演' });
  await expect(preview.getByRole('heading', { name: '数据迁移中…' })).toBeVisible();
  await page.clock.fastForward(1_200);
  await expect(preview.getByRole('status')).toHaveText('正在复制数据文件');
  await preview.getByRole('button', { name: '关闭窗口' }).click();
  await page
    .getByRole('alertdialog', { name: /正在迁移数据.*预演/ })
    .getByRole('button', { name: '继续等待' })
    .click();
  await page.clock.fastForward(5_000);
  await expect(preview.getByRole('heading', { name: '迁移已完成' })).toBeVisible();
  await preview.getByRole('button', { name: /模拟重新启动软件/ }).click();
  await expect(preview).toBeHidden();

  await page.getByRole('button', { name: '重置数据', exact: true }).click();
  confirmation = page.getByRole('alertdialog', { name: '重置用户数据' });
  await expect(confirmation.getByText('动效预演', { exact: true })).toBeVisible();
  await page.clock.fastForward(5_100);
  await confirmation.getByRole('button', { name: '确认重置', exact: true }).click();
  await expect(preview.getByRole('heading', { name: '数据重置中…' })).toBeVisible();
  await page.clock.fastForward(3_600);
  await expect(preview.getByRole('button', { name: '模拟重新启动软件（15 秒）' })).toBeVisible();
  await page.clock.fastForward(15_200);
  await expect(preview).toBeHidden();
  await expect(page.getByText('C:\\Islune\\data', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls),
  ).toEqual(['preview', 'preview']);
});

test('storage confirmations require five seconds and a valid migration destination', async ({
  page,
}) => {
  await mockNative(page, 'main');
  await page.clock.install();
  await page.goto('/settings?section=data');
  await page.getByRole('button', { name: '更改目录', exact: true }).click();
  const confirmation = page.getByRole('alertdialog', { name: '更改数据存储目录' });
  await expect(confirmation.getByText('C:\\Islune\\data')).toBeVisible();
  await confirmation.getByRole('button', { name: '选择文件夹' }).click();
  await expect(confirmation.getByText('D:\\Islune')).toBeVisible();
  const migrate = confirmation.getByRole('button', { name: /确认迁移/ });
  await expect(migrate).toBeDisabled();
  await page.clock.fastForward(5_100);
  await expect(migrate).toBeEnabled();
  await confirmation.getByRole('button', { name: '取消' }).click();
  await expect(confirmation).toBeHidden();
  await page.getByRole('button', { name: '重置数据', exact: true }).click();
  const reset = page.getByRole('alertdialog', { name: '重置用户数据' });
  await expect(reset.getByText('无法撤销', { exact: true })).toBeVisible();
  await expect(reset.getByRole('button', { name: /确认重置/ })).toBeDisabled();
  await page.clock.fastForward(5_100);
  await reset.getByRole('button', { name: '确认重置', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls))
    .toEqual(['begin']);
});

test('maintenance warns on close and exposes completion actions after work finishes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 520, height: 430 });
  await mockNative(page, 'storage-maintenance');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '数据迁移中…' })).toBeVisible();
  const progress = page.getByRole('progressbar');
  await expect(progress).not.toHaveAttribute('aria-valuenow');
  await page.evaluate(() =>
    Object.assign((window as unknown as MaintenanceFixture).storageTest.status, {
      step: '正在校验数据文件',
      percent: 64,
    }),
  );
  await expect(progress).toHaveAttribute('aria-valuenow', '64');
  await page.getByRole('button', { name: '关闭窗口' }).click();
  const warning = page.getByRole('alertdialog');
  await expect(warning).toContainText('当前步骤为正在校验数据文件');
  await expect(warning.getByRole('button')).toHaveCount(1);
  await warning.getByRole('button', { name: '继续等待' }).click();
  await expect(warning).toBeHidden();
  await page.evaluate(() =>
    Object.assign((window as unknown as MaintenanceFixture).storageTest.status, {
      percent: 100,
      phase: 'done',
      seconds: 15,
    }),
  );
  await expect(progress).toHaveAttribute('aria-valuenow', '100');
  await expect(page.getByRole('heading', { name: '迁移已完成' })).toBeVisible();
  await page.getByRole('button', { name: '重新启动软件（15 秒）' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls))
    .toEqual(['completion-visible', 'restart']);
});

test('a fast reset fills the bar and rolls the percentage before showing completion', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mockNative(page, 'storage-maintenance', {
    kind: 'reset',
    percent: 100,
    phase: 'done',
    reduceMotion: false,
  });
  await page.goto('/');
  const progress = page.getByRole('progressbar');
  const fill = progress.locator('.progress-bar__fill');
  const percent = page.locator('.storage-maintenance__percent');
  await expect(progress).toHaveAttribute('aria-valuenow', '100');
  await expect(page.getByRole('heading', { name: '数据重置中…' })).toBeVisible();
  await expect(page.getByRole('button', { name: /重新启动软件/ })).toHaveCount(0);
  await expect
    .poll(() =>
      fill.evaluate((element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).a),
    )
    .toBeLessThan(1);
  await expect(percent.locator('.storage-digit-glyph').first()).toHaveCSS(
    'animation-name',
    'storage-digit-roll',
  );
  await expect(page.getByRole('heading', { name: '重置已完成' })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新启动软件（15 秒）' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls))
    .toEqual(['completion-visible']);
});

test('later progress updates animate the bar and roll the changed digits', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mockNative(page, 'storage-maintenance', { percent: 26, reduceMotion: false });
  await page.goto('/');
  const progress = page.getByRole('progressbar');
  const fill = progress.locator('.progress-bar__fill');
  await expect(progress).toHaveAttribute('aria-valuenow', '26');
  await expect(fill).toHaveCSS('transform', 'matrix(0.26, 0, 0, 1, 0, 0)');
  await page.evaluate(() => {
    (window as unknown as MaintenanceFixture).storageTest.status.percent = 64;
  });
  await expect(progress).toHaveAttribute('aria-valuenow', '64');
  const glyphs = page.locator('.storage-maintenance__percent .storage-digit-glyph');
  await expect(glyphs).toHaveCount(6);
  await expect(glyphs.last()).toHaveCSS('animation-name', 'storage-digit-settle');
  await expect(fill).toHaveCSS('transform', 'matrix(0.64, 0, 0, 1, 0, 0)');
});
