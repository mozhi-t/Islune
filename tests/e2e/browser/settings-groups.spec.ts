import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { expectAboutEntrance } from '../fixtures/about';
import { seedPluginCache } from '../fixtures/plugin-cache';

const menus = [
  ['general', '通用', ['语言与地区', '启动与退出', '窗口', '性能']],
  ['appearance', '外观', ['界面主题', '界面与材质', '辅助功能']],
  ['home-navigation', '首页与导航', ['主页', '导航入口', '排列顺序']],
  ['shortcuts', '快捷键', ['搜索', '页面导航', '通知']],
  ['notifications', '通知', ['接收与显示', '暂停与勿扰', '自动勿扰']],
  ['data', '数据管理', ['存储分析', '本地存储', '维护与清理', '导出与恢复']],
  ['privacy', '隐私与数据安全', ['隐私安全', '数据安全', '秘钥管理']],
  ['sync', '同步与备份', ['历史备份']],
  ['plugins', '插件管理', ['插件市场与更新']],
  ['update', '软件更新', ['软件版本', '更新偏好']],
  ['about', '关于', ['应用信息', '开发者', '项目与社区', '使用的项目']],
] as const;

async function syncFixture(page: Page, configured = true) {
  await page.addInitScript((configured) => {
    const modeKey = 'ui.developerMode';
    const previewKey = 'ui.developer.previewTransitions';
    const storageCalls: string[] = [];
    const original = {
      vaultId: 'preview',
      endpoint: configured ? 'https://s3.example.com' : '',
      region: 'local',
      bucket: configured ? 'preview' : '',
      prefix: 'personal/',
      pathStyle: true,
      storageSourceEnabled: configured,
      storageSourceName: '',
      enabled: false,
      syncIntervalMinutes: 15,
      localBackupEnabled: true,
      localBackupIntervalHours: 12,
      cloudKeyBackupEnabled: true,
      cloudBackupEnabled: false,
      cloudBackupIntervalHours: 24,
    };
    let config: typeof original =
      JSON.parse(sessionStorage.getItem('sync.config') ?? 'null') ?? original;
    let health = JSON.parse(sessionStorage.getItem('sync.health') ?? 'null') ?? {
      state: configured ? 'healthy' : 'unverified',
    };
    const sampleKey = 'ISLUNE-RK1-' + Array(18).fill('XXXXX').join('-');
    const keyProtection = { passphraseSet: false, backedUp: false };
    let activePassphrase = '';
    let verified = false;
    const status = () => ({
      keyProtection: { ...keyProtection },
      config: { ...config, storageSourceVerification: health },
      configured: !!config.bucket,
      storageSourceHealth: health,
      deviceId: 'preview',
      phase: 'idle',
      pendingChanges: 2,
      conflicts: 1,
      lastSyncAt: null,
      lastBackupAt: null,
      lastCloudBackupAt: null,
    });
    const persist = () => {
      sessionStorage.setItem('sync.config', JSON.stringify(config));
      sessionStorage.setItem('sync.health', JSON.stringify(health));
    };
    const verify = (activate = false) => {
      health =
        config.endpoint === 'https://offline.example.com'
          ? { state: 'connectionFailed', message: '对象存储请求失败' }
          : { state: 'healthy' };
      if (health.state !== 'healthy') config.storageSourceEnabled = false;
      else if (activate) {
        config.storageSourceEnabled = true;
        config.enabled = true;
      }
      persist();
    };
    const handlers = new Map<number, (event: unknown) => void>();
    const events = new Map<number, string>();
    let nextId = 1;
    let recordingShortcut = false;
    const progress = (id: string | undefined, step: string, count?: [number, number]) => {
      for (const [handler, event] of events) {
        if (event === 'storage-verification-progress') {
          handlers.get(handler)?.({ id: handler, event, payload: { id, step, count } });
        }
      }
    };
    Object.assign(window, {
      isTauri: true,
      __storagePreviewCalls: storageCalls,
      __pressRegisteredShortcut: () => {
        if (!recordingShortcut) return;
        for (const [handler, event] of events) {
          if (event === 'record-global-shortcut') handlers.get(handler)?.({ id: handler, event });
        }
      },
      __warnStorageExit: () => {
        const event = 'storage-verification-exit-blocked';
        for (const [handler, name] of events) {
          if (name === event) {
            handlers.get(handler)?.({
              id: handler,
              event,
              payload: '强制退出会中断迁移或首次同步，请等待当前步骤完成。',
            });
          }
        }
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: (handler: (event: unknown) => void) => {
          handlers.set(nextId, handler);
          return nextId++;
        },
        async invoke(
          command: string,
          args: {
            key?: string;
            value?: unknown;
            patch?: Record<string, unknown>;
            id?: string;
            accelerator?: string | null;
            active?: boolean;
            target?: { label?: string };
            event?: string;
            handler?: number;
            eventId?: number;
            jobId?: string;
            vaultId?: string;
            enabled?: boolean;
            recoveryKey?: string;
            verificationId?: string;
            change?: { action: 'change' | 'delete'; passphrase?: string };
            passphrase?: string | null;
            content?: string;
            path?: string;
            asJson?: boolean;
            request?: {
              action?: string;
              recoveryKey?: string;
              passphrase?: string;
              useCloudPassphrase?: boolean;
              change?: { setting: string; value: unknown };
              config?: typeof original;
            };
          } = {},
        ) {
          if (
            [
              'sync_configure',
              'storage_source_delete',
              'storage_verify',
              'storage_adoption_dismiss',
            ].includes(command)
          ) {
            storageCalls.push(command);
          }
          if (command.startsWith('sync_clone_')) {
            return Reflect.get(window, 'mockPairing')?.(command, args) ?? null;
          }
          switch (command) {
            case 'plugin:event|listen':
              if (args.event !== 'record-global-shortcut' || args.target?.label === 'main') {
                events.set(args.handler!, args.event!);
              }
              return args.handler;
            case 'plugin:event|unlisten':
              events.delete(args.eventId!);
              handlers.delete(args.eventId!);
              return null;
            case 'privacy_password_status':
              return { enabled: false, locked: false };
            case 'setting_get':
              if (args.key === modeKey || args.key === previewKey)
                return sessionStorage.getItem(args.key) === 'true';
              if (args.key === 'ui.shortcuts')
                return JSON.parse(sessionStorage.getItem(args.key) ?? 'null');
              return args.key === 'onboarding.completed' ? true : null;
            case 'setting_set':
              if (args.key === modeKey || args.key === previewKey)
                sessionStorage.setItem(args.key, String(args.value));
              return null;
            case 'notification_settings_get':
            case 'notification_settings_update': {
              const key = 'notifications.preferences';
              const preferences = {
                ...JSON.parse(sessionStorage.getItem(key) ?? '{}'),
                ...args.patch,
              };
              if (command === 'notification_settings_update') {
                sessionStorage.setItem(key, JSON.stringify(preferences));
              }
              return { preferences, disturb: preferences.doNotDisturb ? 'manual' : 'off' };
            }
            case 'shortcut_recording':
              recordingShortcut = !!args.active;
              return null;
            case 'shortcut_set': {
              if (args.accelerator === 'CommandOrControl+Shift+F10') {
                throw { code: 'SHORTCUT_UNAVAILABLE', message: '快捷键服务暂不可用' };
              }
              const shortcuts = JSON.parse(sessionStorage.getItem('ui.shortcuts') ?? '{}');
              shortcuts.desktop ??= {};
              if (args.accelerator === null) {
                delete shortcuts[args.id!];
                delete shortcuts.desktop[args.id!];
              } else {
                shortcuts.desktop[args.id!] = args.accelerator;
              }
              sessionStorage.setItem('ui.shortcuts', JSON.stringify(shortcuts));
              return shortcuts;
            }
            case 'plugin_list':
              return [];
            case 'backup_list':
              return sessionStorage.getItem('test.migrationSnapshot')
                ? [
                    {
                      id: 'migration',
                      path: 'demo/pre-migration-test.db',
                      size: 2097152,
                      createdAt: '2026-12-26T12:00:00Z',
                      snapshotKind: 'migration',
                    },
                    {
                      id: 'restore',
                      path: 'demo/pre-restore-test.db',
                      size: 3145728,
                      createdAt: '2026-12-26T09:00:00Z',
                      snapshotKind: 'restore',
                    },
                    {
                      id: 'archive',
                      path: 'demo/demo.islune-backup',
                      size: 7340032,
                      createdAt: '2026-12-25T09:10:00Z',
                    },
                  ].filter((record) => record.id !== document.documentElement.dataset.deletedId)
                : [];
            case 'backup_delete_snapshot':
              document.documentElement.dataset.deletedSnapshot = JSON.stringify(args);
              document.documentElement.dataset.deletedId = String(args.backupId);
              return;
            case 'backup_restore':
              document.documentElement.dataset.restoredPath = args.path ?? '';
              return {};
            case 'sync_status':
              return status();
            case 'recovery_export':
              return args.asJson ? '{"format":"islune-recovery-v1","key":"[REDACTED]"}' : sampleKey;
            case 'recovery_import':
              if (args.recoveryKey !== sampleKey && args.passphrase !== 'legacy passphrase')
                throw { message: '根秘钥不匹配' };
              return status();
            case 'recovery_set_cloud_backup':
              if (args.vaultId !== config.vaultId) throw { message: '数据库已切换' };
              config.cloudKeyBackupEnabled = !!args.enabled;
              if (args.enabled && keyProtection.passphraseSet && config.storageSourceEnabled)
                keyProtection.backedUp = true;
              persist();
              return status();
            case 'recovery_set_passphrase':
              if (args.passphrase !== 'sample protection phrase')
                throw { message: '保护口令不匹配' };
              activePassphrase = args.passphrase;
              keyProtection.passphraseSet = true;
              keyProtection.backedUp = config.cloudKeyBackupEnabled && config.storageSourceEnabled;
              return { message: '保护口令已设置' };
            case 'recovery_verify_passphrase':
              verified =
                !!activePassphrase &&
                activePassphrase === args.passphrase &&
                args.vaultId === config.vaultId;
              if (!verified) throw { message: '当前保护口令不正确，请重新输入' };
              return {
                verificationId: 'once',
                scope: config.cloudKeyBackupEnabled && keyProtection.backedUp ? 'cloud' : 'local',
              };
            case 'recovery_update_passphrase':
              if (!verified || args.verificationId !== 'once' || !args.change)
                throw { message: '验证已失效' };
              verified = false;
              if (args.change.action === 'change' && !args.change.passphrase)
                throw { message: '缺少新口令' };
              activePassphrase = args.change.action === 'delete' ? '' : args.change.passphrase!;
              keyProtection.passphraseSet = !!activePassphrase;
              keyProtection.backedUp =
                !!activePassphrase && config.cloudKeyBackupEnabled && config.storageSourceEnabled;
              return null;
            case 'plugin:dialog|save':
              return sessionStorage.getItem('test.rootKeyFile') ?? 'Islune-root-key.txt';
            case 'file_export':
              if (args.path?.endsWith('.json')) {
                if (JSON.parse(args.content!).format !== 'islune-recovery-v1')
                  throw { message: '不是 JSON' };
                sessionStorage.setItem('test.legacyKeySaved', 'true');
              } else if (args.content !== sampleKey) throw { message: '根秘钥内容不匹配' };
              return null;
            case 'storage_adoption_status':
              return { id: 'resume-job', phase: 'ready', message: null };
            case 'retained_databases':
              return [
                {
                  id: 'retained-db',
                  createdAt: new Date(Date.now() - 86_400_000).toISOString(),
                  expiresAt: new Date(Date.now() + 5.5 * 86_400_000).toISOString(),
                },
              ];
            case 'storage_verify':
              if (args.request?.action === 'setPassphrase') {
                progress(args.jobId, 'passphrase');
                return { state: 'ready' };
              }
              if (args.request?.action === 'recoveryKey') {
                progress(args.jobId, 'key');
                if (
                  args.request.useCloudPassphrase
                    ? args.request.recoveryKey !== '' ||
                      args.request.passphrase !== 'sample protection phrase'
                    : args.request.recoveryKey !== sampleKey
                ) {
                  throw { message: '根秘钥不匹配' };
                }
                verify();
                return { state: 'confirmSync', vaultId: 'preview', changesRoot: false };
              }
              if (args.request?.action === 'confirmSync' || args.request?.action === 'resume') {
                if (args.request.action === 'confirmSync') {
                  for (const step of ['trySnapshot', 'tryBackup', 'replayLogs']) {
                    progress(args.jobId, step);
                    await new Promise((resolve) => setTimeout(resolve, 1200));
                  }
                }
                progress(args.jobId, 'firstSync', [52, 1123]);
                await new Promise((resolve) => setTimeout(resolve, 900));
                verify(true);
                return { state: 'ready' };
              }
              progress(args.jobId, 'connection');
              await new Promise((resolve) => setTimeout(resolve, 550));
              if (config.endpoint === 'https://existing.example.com') {
                progress(args.jobId, 'bucket');
                return { state: 'recoveryKey', vaultId: 'preview' };
              }
              verify();
              if (health.state !== 'healthy') throw { message: health.message };
              progress(args.jobId, 'initialize');
              progress(args.jobId, 'firstSync', [0, 2]);
              const firstSync = (window as Window & { __firstSync?: Promise<void> }).__firstSync;
              await (firstSync ?? new Promise((resolve) => setTimeout(resolve, 450)));
              verify(true);
              return { state: 'synced', conflicts: 0 };
            case 'sync_configure': {
              const next = args.request!.config!;
              if (config.syncIntervalMinutes !== next.syncIntervalMinutes) {
                await new Promise((resolve) => setTimeout(resolve, 150));
              }
              if (config.endpoint !== next.endpoint || config.bucket !== next.bucket) {
                health = { state: 'unverified' };
                next.storageSourceEnabled = false;
              } else if (next.storageSourceEnabled && health.state !== 'healthy') {
                throw { message: '请先验证存储源，再启用' };
              }
              config = next;
              persist();
              return status();
            }
            case 'storage_source_delete':
              config = {
                ...config,
                endpoint: '',
                bucket: '',
                region: 'us-east-1',
                prefix: 'islune',
                pathStyle: true,
                storageSourceName: '',
                storageSourceEnabled: false,
                enabled: false,
              };
              health = { state: 'unverified' };
              persist();
              return status();
            case 'backup_configure': {
              const { setting, value } = args.request!.change!;
              config = { ...config, [setting]: value };
              persist();
              return status();
            }
            case 'sync_conflicts':
              return [
                {
                  id: 'preview-conflict',
                  plugin_id: 'official.notes',
                  local_payload: { title: '当前版本' },
                  remote_payload: { title: '传入版本' },
                },
              ];
            default:
              return null;
          }
        },
      },
    });
  }, configured);
}

test('migration snapshots explain what will be restored before replacing data', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => sessionStorage.setItem('test.migrationSnapshot', '1'));
  await syncFixture(page, false);
  await page.goto('/settings?section=sync');
  const group = page.getByRole('region', { name: '历史备份', exact: true });
  const restore = group.getByRole('button', { name: '恢复', exact: true });
  await expect(restore).toHaveCount(3);
  await expect(group.getByText(/恢复前快照 · 仅数据库/)).toBeVisible();
  await expect(group.getByText(/升级前快照 · 仅数据库/)).toBeVisible();
  await expect(group.getByText(/本地加密备份/)).toHaveCount(1);
  await group.screenshot({
    path: testInfo.outputPath('local-backups.png'),
    animations: 'disabled',
  });
  const remove = group.getByRole('button', { name: /删除升级前快照/ });
  await expect(remove).toHaveCount(1);
  await remove.click();
  await expect(page.getByText(/将永久删除/)).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-deleted-snapshot');
  await restore.first().click();
  await expect(page.getByText(/附件沿用本机文件/)).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-restored-path');
  await restore.first().click();
  await page.getByRole('button', { name: '恢复备份', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-restored-path',
    'demo/pre-migration-test.db',
  );
  await remove.click();
  await page.getByRole('button', { name: '删除快照', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-deleted-snapshot',
    JSON.stringify({ backupId: 'migration' }),
  );
  await expect(remove).toHaveCount(0);
  await expect(group.getByRole('button', { name: /删除恢复前快照/ })).toHaveCount(1);
});

async function waitForStorageSheet(page: Page) {
  await page.waitForFunction(() => {
    const sheet = document.querySelector('.storage-source-sheet [data-slot="sheet-dialog"]');
    const bounds = sheet?.getBoundingClientRect();
    return bounds && bounds.top >= 0 && bounds.bottom <= window.innerHeight + 1;
  });
}

async function seedScrollableNavigation(page: Page) {
  // A fresh host can have no plugin pages. Supply enough real page declarations to exercise scrolling.
  await seedPluginCache(page, {
    plugins: Array.from({ length: 12 }, (_, index) => ({
      id: 'org.example.tool' + index,
      name: '示例工具 ' + index,
      enabled: true,
      manifest: {
        entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
        contributes: { pages: [{ id: 'tool' + index }] },
      },
    })),
  });
}

test('settings navigation reaches the bottom and stays fixed while content scrolls', async ({
  page,
}) => {
  await page.goto('/settings');
  await seedScrollableNavigation(page);
  const navigation = page.getByRole('navigation', { name: '设置分类' });
  await navigation.getByRole('button').first().waitFor();
  const widths = await navigation
    .getByRole('button')
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().width));
  await mkdir('.test-runtime/ui', { recursive: true });
  await page.screenshot({
    path: `.test-runtime/ui/settings-layout-${process.env.ISLUNE_PALETTE_PROFILE ?? 'current'}.png`,
    animations: 'disabled',
  });
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
  await expect(navigation).toHaveCSS('border-inline-end-width', '1px');
  await expect(navigation.getByRole('button').first()).toHaveCSS('justify-content', 'flex-start');
  const generalButton = navigation.getByRole('button', { name: '通用', exact: true });
  await expect(generalButton).toHaveCSS('border-top-width', '0px');
  await expect(generalButton).toHaveCSS('box-shadow', 'none');
  for (const viewport of [
    { width: 1440, height: 720 },
    { width: 780, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(navigation.getByRole('button', { name: '关于', exact: true })).toBeInViewport({
      ratio: 1,
    });
    await navigation.getByRole('button', { name: '首页与导航', exact: true }).click();
    const shell = page.locator('main.content');
    const content = page
      .getByRole('region', { name: '首页与导航内容', exact: true })
      .locator('.settings-menu-content');
    const firstButton = navigation.getByRole('button').first();
    const before = (await navigation.boundingBox())!;
    const buttonBefore = await firstButton.boundingBox();
    const { y, height } = (await shell.boundingBox())!;
    expect(before.y + before.height).toBeCloseTo(y + height, 0);
    await expect(navigation).toHaveCSS('flex-direction', 'column');
    await expect(navigation).toHaveCSS('border-inline-end-width', '1px');
    await content.hover();
    await page.mouse.wheel(0, 720);
    await expect.poll(() => content.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await shell.evaluate((element) => element.scrollTop)).toBe(0);
    expect(await navigation.boundingBox()).toEqual(before);
    expect(await firstButton.boundingBox()).toEqual(buttonBefore);
    await navigation.getByRole('button', { name: '数据管理', exact: true }).click();
    const data = page.getByRole('region', { name: '数据管理内容', exact: true });
    await expect
      .poll(() => data.locator('.settings-menu-content').evaluate((element) => element.scrollTop))
      .toBe(0);
    await expect(data.getByRole('heading', { name: '数据管理', exact: true })).toBeInViewport();
  }
});

test('settings content tapers toward the exit edge in both navigation directions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 780, height: 600 });
  await page.goto('/settings');
  await seedScrollableNavigation(page);
  await page.addStyleTag({
    content: '.animated-title-incoming, .animated-title-outgoing { animation-play-state: paused; }',
  });
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches('.settings-menu-content, [data-settings-outgoing]')) {
        animation.pause();
        animation.currentTime = (animation.effect!.getTiming().duration as number) / 2;
      }
      return animation;
    };
  });

  const stage = page.locator('[data-settings-stage]');
  const outgoing = stage.locator('[data-settings-outgoing]');
  const live = stage.locator('.settings-menu-content');
  const shape = () =>
    outgoing.evaluate((element) => {
      const style = getComputedStyle(element);
      const matrix = new DOMMatrixReadOnly(style.transform);
      const originY = parseFloat(style.transformOrigin.split(' ')[1]);
      const top = matrix.transformPoint({ y: -originY });
      const bottom = matrix.transformPoint({ y: element.clientHeight - originY });
      return {
        top: element.clientWidth / top.w,
        bottom: element.clientWidth / bottom.w,
        heightRatio: (bottom.y / bottom.w - top.y / top.w) / element.clientHeight,
      };
    });

  await page.getByRole('button', { name: '首页与导航', exact: true }).click();
  const heading = page.getByRole('heading', { name: '首页与导航', exact: true });
  await expect(heading.locator('.animated-title-outgoing')).toHaveText('通用');
  await expect(heading.locator('.animated-title-incoming')).toHaveText('首页与导航');
  await expect(stage).toHaveCSS('overflow', 'clip');
  await expect(outgoing).toHaveAttribute('inert', '');
  await expect(outgoing).toHaveCSS('filter', 'blur(1.25px)');
  await expect(live).toHaveCSS('filter', 'none');
  const upward = await shape();
  expect(upward.top / upward.bottom).toBeCloseTo(0.92, 1);
  expect(upward.heightRatio).toBeCloseTo(1, 1);

  const travel = await outgoing.evaluate((element) => {
    const [animation] = element.getAnimations();
    const duration = animation.effect!.getTiming().duration as number;
    const bounds = element.parentElement!.getBoundingClientRect();
    return [0.25, 0.75].map((time) => {
      animation.currentTime = duration * time;
      return (bounds.bottom - element.getBoundingClientRect().bottom) / bounds.height;
    });
  });
  expect(travel[0]).toBeGreaterThan(0.08);
  expect(travel[0]).toBeLessThan(0.2);
  expect(travel[1]).toBeGreaterThan(0.8);
  expect(travel[1]).toBeLessThan(0.92);
  await live.evaluate((element) => element.getAnimations()[0].finish());
  await expect(outgoing).toHaveCount(0);
  const scrollTop = await live.evaluate((element) => {
    element.scrollTop = 160;
    return element.scrollTop;
  });
  expect(scrollTop).toBeGreaterThan(0);

  await page.goBack();
  const downward = await shape();
  expect(await outgoing.evaluate((element) => element.scrollTop)).toBe(scrollTop);
  expect(await live.evaluate((element) => element.scrollTop)).toBe(0);
  expect(downward.bottom / downward.top).toBeCloseTo(0.92, 1);
  expect(downward.heightRatio).toBeCloseTo(1, 1);
  await stage.evaluate((element) => {
    for (const layer of element.children) layer.getAnimations()[0].currentTime = 65;
  });
  await page.getByRole('button', { name: '关于', exact: true }).click();
  await expect(page.getByRole('region', { name: '关于内容' })).toBeVisible();
  await expect(outgoing.getByText('导航入口', { exact: true })).toHaveCount(1);
  expect(await live.evaluate((element) => element.getAnimations()[0].currentTime)).toBe(65);
  await live.evaluate((element) => element.getAnimations()[0].finish());
  await expect(outgoing).toHaveCount(0);
  await expect(live).toHaveCSS('transform', 'none');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.animated-title-incoming')).toHaveCount(0);
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await expect(outgoing).toHaveCount(0);
  await expect(live).toHaveCSS('transform', 'none');
  await expect(page.getByRole('heading', { name: '通用', exact: true })).toBeVisible();
});

test('every settings menu groups its existing functions into labeled white panels', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/settings');
  const navigation = page.getByRole('navigation', { name: '设置分类' });
  await expect(navigation.getByRole('button')).toHaveText(menus.map(([, menu]) => menu));
  for (const [, menu, groups] of menus) {
    const button = navigation.getByRole('button', { name: menu, exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-current', 'page');
    const icon = button.locator('svg[aria-hidden="true"]');
    await expect(icon).toBeVisible();
    const heading = page
      .getByRole('region', { name: `${menu}内容`, exact: true })
      .getByRole('heading', { name: menu, exact: true });
    await expect(heading.locator('svg[aria-hidden="true"]')).toHaveAttribute(
      'class',
      (await icon.getAttribute('class'))!,
    );
    for (const title of groups) {
      const group = page.getByRole('region', { name: title, exact: true });
      await expect(group).toBeVisible();
      const panel = group.locator(':scope > .setting-group-panel').first();
      await expect(panel).toHaveCSS('border-radius', '12px');
      await expect(panel).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      await expect(panel).toHaveCSS('box-shadow', 'none');
    }
    expect(
      await page
        .locator('.settings-menu-content .setting-row')
        .evaluateAll((rows) => rows.every((row) => !!row.closest('.setting-group-panel'))),
    ).toBe(true);
    expect(await page.locator('.settings-menu-content .setting-group .setting-group').count()).toBe(
      0,
    );
  }
  expect(errors).toEqual([]);
});

test('update settings keep each label on one line beside its dropdown', async ({ page }) => {
  await page.goto('/settings?section=update');
  await expect(page.getByRole('heading', { name: '软件更新', exact: true })).toBeVisible();
  const preferences = page.getByRole('region', { name: '更新偏好' });
  await expect(
    preferences.locator('.software-update-select [data-slot="select-trigger"]'),
  ).toHaveText(['GitHub', 'GitHub', '仅正式版']);
  await expect(preferences.locator('#software-update-channel option[value="beta"]')).toHaveText(
    '正式版+beta版',
  );
  const rows = preferences.locator('.setting-row');
  for (const width of [1353, 780]) {
    await page.setViewportSize({ width, height: 900 });
    const layouts = await rows
      .filter({ has: page.locator('.software-update-select') })
      .evaluateAll((rows) =>
        rows.map((row) => {
          const label = row.querySelector('strong')!;
          const control = row.querySelector('[data-slot="select-trigger"]')!;
          const range = document.createRange();
          range.selectNodeContents(label);
          const rowBox = row.getBoundingClientRect();
          const controlBox = control.getBoundingClientRect();
          return {
            lines: range.getClientRects().length,
            labelEnd: range.getBoundingClientRect().right,
            controlStart: controlBox.left,
            rightMargin: rowBox.right - controlBox.right,
            width: controlBox.width,
          };
        }),
      );
    expect(layouts).toHaveLength(3);
    expect(layouts[0]!.width).toBeCloseTo(layouts[1]!.width);
    expect(layouts[0]!.width).toBeCloseTo(layouts[2]!.width);
    for (const layout of layouts) {
      expect(layout.lines).toBe(1);
      expect(layout.labelEnd).toBeLessThan(layout.controlStart);
      expect(layout.rightMargin).toBeCloseTo(0, 0);
    }
  }
});

test('manual software update checks show a toast for each result', async ({ page }) => {
  await syncFixture(page);
  await page.goto('/settings?section=update');
  const check = page.getByRole('button', { name: '检查更新', exact: true });
  await expect(check).toHaveClass(/\bbutton--outline\b/);
  await expect(check).toHaveAttribute('data-outline-tone', 'accent');
  await page.evaluate(() => {
    const { __TAURI_INTERNALS__: ipc } = window as Window & {
      __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<unknown> };
    };
    const invoke = ipc.invoke;
    const results = [null, '1.5.4-beta.1'];
    ipc.invoke = async (command, args) => {
      if (command !== 'desktop_update_check') return invoke(command, args);
      if (results.length) return results.shift();
      throw { message: '无法连接 GitHub Releases，请稍后重试' };
    };
  });

  const toasts = page.locator('[data-slot="toast"]:not([data-exiting])');
  for (const title of ['当前已是最新版本', '发现新版本 v1.5.4-beta.1', '检查更新失败']) {
    await check.click();
    await expect(toasts.getByText(title, { exact: true })).toBeVisible();
  }
  await expect(toasts.getByText('无法连接 GitHub Releases，请稍后重试')).toBeVisible();
  await expect(check).toBeEnabled();
});

test('About shows the shared app version and opens the desktop brand horizontally', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/settings?section=about');
  await expectAboutEntrance(page, 'horizontal');
});

test('about details stay fully visible in the outgoing settings snapshot', async ({ page }) => {
  await page.goto('/settings?section=about');
  await expect(page.locator('.about-version')).toHaveCSS('opacity', '1');
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const outgoing = document.querySelector('[data-settings-outgoing] .about-hero');
      if (!outgoing) return;
      document.documentElement.dataset.aboutOutgoing = JSON.stringify(
        [...outgoing.querySelectorAll('[data-settings-snapshot-motion]')].map((item) => {
          const style = getComputedStyle(item);
          return [style.opacity, style.animationName];
        }),
      );
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page
    .getByRole('navigation', { name: '设置分类' })
    .getByRole('button', { name: '通用' })
    .click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-about-outgoing',
    JSON.stringify(Array.from({ length: 4 }, () => ['1', 'none'])),
  );
});

test('overflowing about project labels fade and loop when hovered', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings?section=about');
  const font = page.getByRole('link', { name: 'HarmonyOS Sans 界面字体 · 华为字体许可' });
  await expect(font).toHaveAttribute(
    'href',
    'https://developer.huawei.com/consumer/cn/doc/doccenter-ux-design/font-0000001828772001',
  );
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const title = font.locator('strong .about-card-line');
  const license = font.locator('small .about-card-line');
  const track = license.locator('.about-card-track');
  await expect(title).toHaveCSS('mask-image', 'none');
  await expect(license).toHaveCSS('white-space', 'nowrap');
  await expect(license).toHaveCSS('mask-image', /^linear-gradient/);
  expect(await license.evaluate((line) => getComputedStyle(line, '::after').backdropFilter)).toBe(
    'blur(2px)',
  );
  await expect(track).toHaveCSS('animation-name', 'none');

  await font.hover();
  await expect(track).toHaveCSS('animation-iteration-count', 'infinite');
  await expect
    .poll(() => track.evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).m41))
    .toBeLessThan(-8);
  await page.mouse.move(0, 0);
  await expect(track).toHaveCSS('transform', 'none');

  await font.hover();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(track).toHaveCSS('animation-name', 'none');
  await expect(license).toHaveCSS('mask-image', /^linear-gradient/);
});

test('groups keep the settings controls labeled and fit a compact desktop window', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 780, height: 600 });
  await page.goto('/settings?section=appearance');
  await seedPluginCache(page, {
    plugins: ['资料库', '工具箱', '日历', '收藏', '时钟'].map((name, index) => ({
      id: 'org.example.tool' + index,
      name,
      enabled: true,
      version: '1.0.0',
      manifest: {
        entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
        contributes: { pages: [{ id: 'tool' + index }] },
      },
    })),
  });
  await expect(page.getByRole('slider', { name: '背景柔和度' })).toHaveCount(0);
  const theme = page.getByRole('radiogroup', { name: '界面主题' });
  await expect(theme.getByRole('radio')).toHaveCount(3);
  await expect(theme.getByRole('radio', { name: '浅色' })).toBeChecked();
  const accessibility = page.getByRole('region', { name: '辅助功能', exact: true });
  for (const label of ['减少动态效果', '减少透明效果', '高对比度'])
    await expect(accessibility.getByRole('switch', { name: label, exact: true })).toBeEnabled();
  const describedHeight = (await accessibility.locator('.setting-row').first().boundingBox())!
    .height;
  await expect(page.getByRole('region', { name: '导航入口', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '排列顺序', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '首页与导航', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\?section=home-navigation$/);
  const navigation = page.getByRole('region', { name: '导航入口' });
  await expect(navigation.getByRole('switch')).toHaveCount(5);
  const titleOnlyRows = await navigation.locator('.setting-row').evaluateAll((rows) =>
    rows.map((row) => {
      const bounds = row.getBoundingClientRect();
      const center = bounds.top + bounds.height / 2;
      const offset = (element: Element) => {
        const box = element.getBoundingClientRect();
        return Math.abs(box.top + box.height / 2 - center);
      };
      return {
        height: bounds.height,
        titleOffset: offset(row.querySelector('strong')!),
        switchOffset: offset(row.querySelector('[data-slot="switch-control"]')!),
      };
    }),
  );
  for (const row of titleOnlyRows) {
    expect(row.height).toBeCloseTo(describedHeight, 0);
    expect(row.titleOffset).toBeLessThanOrEqual(1);
    expect(row.switchOffset).toBeLessThanOrEqual(1);
  }
  await expect(page.getByRole('region', { name: '排列顺序' }).getByRole('button')).toHaveCount(10);
  const reorderButtons = page.getByRole('region', { name: '排列顺序' });
  const moveUp = reorderButtons.getByRole('button', { name: '上移资料库', exact: true });
  const moveDown = reorderButtons.getByRole('button', { name: '下移资料库', exact: true });
  await expect(moveUp).toBeDisabled();
  await expect(moveUp).toHaveCSS('box-shadow', 'none');
  await expect(moveDown).toHaveClass(/button--outline/);
  await expect(moveDown).toHaveCSS('border-top-width', '1px');
  await expect(moveDown).not.toHaveCSS('box-shadow', 'none');
  await page.getByRole('button', { name: '快捷键', exact: true }).click();
  const shortcut = page
    .locator('#setting-shortcut-search')
    .getByRole('button', { name: /^搜索与命令，/ });
  await shortcut.click();
  await expect(shortcut).toHaveText('请按下快捷键');
  await expect(shortcut).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(shortcut).toHaveText('Ctrl / ⌘ + Shift + F');
  for (const [, menu] of menus) {
    await page
      .getByRole('navigation', { name: '设置分类' })
      .getByRole('button', { name: menu, exact: true })
      .click();
    expect(
      await page
        .locator('.settings-menu-content')
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      menu,
    ).toBe(true);
    expect(
      await page
        .locator('.setting-group-panel')
        .evaluateAll((panels) =>
          panels.every((panel) => panel.scrollWidth <= panel.clientWidth + 1),
        ),
      menu,
    ).toBe(true);
  }
  await page.getByRole('button', { name: '通知', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\?section=notifications$/);
  for (const [group, label] of [
    ['接收与显示', '通知提醒'],
    ['暂停与勿扰', '勿扰模式'],
  ]) {
    const notificationSettings = page.getByRole('region', { name: group, exact: true });
    await expect(
      notificationSettings.getByRole('switch', { name: label, exact: true }),
    ).toBeEnabled();
  }
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await expect(page.getByRole('heading', { name: '外观', exact: true })).toBeVisible();
  await mkdir('test-results/settings-groups', { recursive: true });
  await page.screenshot({ path: 'test-results/settings-groups/appearance-compact.png' });
});

test('notification settings save the channel, count down, resume, and accept a custom pause', async ({
  page,
}) => {
  await syncFixture(page);
  await page.clock.install({ time: new Date(2026, 11, 2, 19) });
  await page.goto('/settings?section=notifications');
  const channel = page.locator('#setting-notification-channel').getByRole('button');
  const duration = page.getByRole('button', { name: /暂停时长/ });
  await expect(channel).toHaveText('Windows 通知');
  await channel.click();
  await page.getByRole('option', { name: '应用样式' }).click();
  await expect(channel).toHaveText('应用样式');

  await expect(duration).toHaveText('选择时长');
  await duration.click();
  const listbox = page.getByRole('listbox');
  await expect(listbox.getByRole('option')).toHaveText([
    '1 小时',
    '3 小时',
    '6 小时',
    '12 小时',
    '今天',
    '自定义时长',
  ]);
  await listbox.getByRole('option', { name: '3 小时' }).click();
  const timer = page.getByRole('timer');
  const end = page.getByRole('button', { name: '结束', exact: true });
  await expect(timer).toHaveText(/剩余\s*(03:00:00|02:59:\d{2})/);
  await expect(duration).toHaveCount(0);
  await expect(end).toBeFocused();
  await page.reload();
  await expect(channel).toHaveText('应用样式');
  await expect(timer).toHaveText(/剩余\s*(03:00:00|02:59:\d{2})/);
  await page.clock.fastForward(60 * 60_000 + 5000);
  await expect(timer).toHaveText(/剩余\s*01:59:\d{2}/);

  await end.click();
  await expect(timer).toHaveCount(0);
  await expect(duration).toBeFocused();
  await duration.click();
  await listbox.getByRole('option', { name: '今天' }).click();
  await expect(timer).toHaveText(/剩余\s*03:59:\d{2}/);
  await end.click();
  await expect(timer).toHaveCount(0);

  await duration.click();
  await listbox.getByRole('option', { name: '自定义时长' }).click();
  const dialog = page.getByRole('dialog', { name: '自定义暂停时长' });
  const minutes = dialog.getByRole('spinbutton', { name: '暂停时长（分钟）' });
  await expect(minutes).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(duration).toHaveText('选择时长');
  await duration.click();
  await listbox.getByRole('option', { name: '自定义时长' }).click();
  await minutes.fill('7');
  await dialog.getByRole('button', { name: '暂停', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(timer).toHaveText(/剩余\s*(00:07:00|00:06:\d{2})/);
  const manual = page.getByRole('switch', { name: '勿扰模式', exact: true });
  await manual.press('Space');
  await expect(end).toBeDisabled();
  await page.clock.fastForward(2 * 60_000 + 5000);
  await expect(timer).toHaveText(/剩余\s*00:04:\d{2}/);
  await page.clock.fastForward(5 * 60_000);
  await expect(timer).toHaveCount(0);
  await expect(duration).toBeDisabled();
  await manual.press('Space');
  await expect(duration).toBeEnabled();
});

test('automatic do-not-disturb schedules can be added, edited and enabled independently', async ({
  page,
}) => {
  await syncFixture(page);
  await page.goto('/settings?section=notifications');
  const group = page.getByRole('region', { name: '自动勿扰', exact: true });
  const automatic = group.getByRole('switch', { name: '按时段开启' });
  await automatic.press('Space');
  await expect(automatic).toBeChecked();
  const add = group.getByRole('button', { name: '添加时段' });
  for (const name of ['夜间时段', '工作日时段']) {
    await add.click();
    const dialog = page.getByRole('dialog', { name: '添加勿扰时段' });
    await dialog.getByRole('textbox', { name: '名称' }).fill(name);
    await expect(dialog.getByRole('button', { name: '选择开始时间，22:00' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '选择结束时间，07:00' })).toBeVisible();
    await expect(dialog.locator('[data-slot="checkbox-control"]').first()).toHaveCSS(
      'border-radius',
      '4px',
    );
    await expect(dialog.getByText('结束时间为次日 07:00。')).toBeVisible();
    if (name === '工作日时段') {
      await dialog.getByRole('checkbox', { name: '周六' }).press('Space');
      await dialog.getByRole('checkbox', { name: '周日' }).press('Space');
    }
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).toHaveCount(0);
  }
  await page.reload();
  await expect(automatic).toBeChecked();
  await expect(group.getByRole('switch', { name: '夜间时段' })).toBeChecked();
  await expect(group.getByText('周一、周二、周三、周四、周五 · 22:00–次日 07:00')).toBeVisible();
  await group.getByRole('switch', { name: '夜间时段' }).press('Space');
  await expect(group.getByRole('switch', { name: '夜间时段' })).not.toBeChecked();
  await group.getByRole('button', { name: '编辑工作日时段' }).click();
  const edit = page.getByRole('dialog', { name: '编辑勿扰时段' });
  await edit.getByRole('textbox', { name: '名称' }).fill('工作日休息');
  await edit.getByRole('button', { name: '保存' }).click();
  await expect(group.getByRole('switch', { name: '工作日休息' })).toBeChecked();
  const deleteSchedule = group.getByRole('button', { name: '删除工作日休息' });
  await deleteSchedule.click();
  await expect(group.getByRole('switch', { name: '工作日休息' })).toHaveCount(0);
});

test('the schedule time picker wraps, accepts keyboard input and rolls to the current time', async ({
  page,
}) => {
  await syncFixture(page);
  await page.clock.setFixedTime(new Date(2026, 11, 3, 13, 10, 15));
  await page.goto('/settings?section=notifications');
  await page.getByRole('button', { name: '添加时段' }).click();
  const editor = page.getByRole('dialog', { name: '添加勿扰时段' });
  await editor.getByRole('textbox', { name: '名称' }).fill('工作结束');
  const trigger = editor.getByRole('button', { name: /^选择开始时间/ });
  const input = editor.locator('.time-picker').first();
  const hourInput = input.locator('[data-type="hour"]');
  const minuteInput = input.locator('[data-type="minute"]');
  await hourInput.click();
  await page.keyboard.type('08');
  await minuteInput.click();
  await page.keyboard.type('42');
  await expect(trigger).toHaveAccessibleName('选择开始时间，08:42');
  const inlineParts = await input.locator('.time-picker-input').evaluate((field) =>
    Array.from(field.children)
      .sort((left, right) => left.getBoundingClientRect().left - right.getBoundingClientRect().left)
      .map((part) => part.textContent),
  );
  expect(inlineParts).toEqual(['08', ':', '42']);
  const picker = page.getByRole('dialog', { name: '选择开始时间' });
  await expect(picker).toHaveCount(0);

  const clockBounds = (await trigger.boundingBox())!;
  await page.mouse.move(
    clockBounds.x + clockBounds.width / 2,
    clockBounds.y + clockBounds.height / 2,
  );
  await page.mouse.down();
  await expect(trigger).toHaveCSS('transform', 'none');
  await expect(trigger).toHaveCSS('scale', 'none');
  await page.mouse.up();
  const hours = picker.getByRole('spinbutton', { name: '小时' });
  const minutes = picker.getByRole('spinbutton', { name: '分钟' });
  await expect(picker.getByRole('spinbutton')).toHaveCount(2);
  await picker.getByRole('spinbutton').evaluateAll(([hour, minute]) => {
    hour.dispatchEvent(new WheelEvent('wheel', { deltaY: 30, cancelable: true }));
    minute.dispatchEvent(new WheelEvent('wheel', { deltaY: -30, cancelable: true }));
    hour.dispatchEvent(new WheelEvent('wheel', { deltaY: -30, cancelable: true }));
  });
  await expect(hours).toHaveAttribute('aria-valuenow', '8');
  await expect(minutes.locator('[data-center]')).toHaveText('41');
  const overnightHint = editor.getByText('结束时间为次日 07:00。');
  await expect(overnightHint).toBeVisible();
  const expandedHeight = await editor.evaluate((element: HTMLElement) => element.offsetHeight);

  await hours.press('End');
  await hours.hover();
  await page.mouse.wheel(0, 30);
  await expect(hours).toHaveAttribute('aria-valuenow', '0');
  await expect(hours.locator('[data-center]')).toHaveText('00');
  await expect(overnightHint).toHaveCount(0);
  await expect
    .poll(() => editor.evaluate((element: HTMLElement) => element.offsetHeight))
    .toBeLessThan(expandedHeight);

  const bounds = (await hours.boundingBox())!;
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 30, { steps: 5 });
  await expect(hours.locator('[data-center]')).toHaveText('23');
  await page.waitForTimeout(120);
  await page.mouse.up();
  await expect(hours).toHaveAttribute('aria-valuenow', '23');

  await minutes.press('5');
  await minutes.press('9');
  await expect(minutes).toHaveAttribute('aria-valuenow', '59');
  await picker.getByRole('button', { name: '现在' }).click();
  await expect(hours).toHaveAttribute('aria-valuenow', '13');
  await expect(minutes.locator('[data-center]')).toHaveText('10');
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(editor).toBeVisible();
  await expect(trigger).toHaveAccessibleName('选择开始时间，13:10');
  await editor.getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('每天 · 13:10–次日 07:00')).toBeVisible();
});

test('shortcuts record in place, preserve conflicting bindings and activate saved actions', async ({
  page,
}) => {
  await syncFixture(page);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('ui.shortcuts')) {
      sessionStorage.setItem(
        'ui.shortcuts',
        JSON.stringify({
          search: 'CommandOrControl+K',
          close: 'CommandOrControl+Alt+Q',
          capture: 'CommandOrControl+Shift+F9',
        }),
      );
    }
  });
  await page.goto('/settings?section=shortcuts');
  const shortcuts = page.getByRole('region', { name: '快捷键内容' });
  await expect(shortcuts.getByRole('heading', { name: '快捷键', exact: true })).toBeVisible();
  await expect(shortcuts.locator('[data-settings-heading] > p')).toHaveCount(0);
  await expect(shortcuts.getByRole('img', { name: '全局快捷键' })).toHaveCount(0);
  await expect(shortcuts.getByText('快速收集', { exact: true })).toHaveCount(0);
  await expect(shortcuts.getByText('撤销 / 重做', { exact: true })).toHaveCount(0);

  const notificationRow = shortcuts.locator('#setting-shortcut-notifications');
  const notification = notificationRow.getByRole('button', { name: /^打开通知中心，/ });
  await expect(notification).toHaveText('Ctrl / ⌘ + Alt + D');
  await notification.focus();
  await page.keyboard.press('Enter');
  await expect(notification).toHaveText('请按下快捷键');
  await expect(async () => {
    await page.evaluate(() => {
      (
        window as typeof window & { __pressRegisteredShortcut: () => void }
      ).__pressRegisteredShortcut();
    });
    await expect(notificationRow.getByText('已用于「快速收集」')).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(notification).toHaveText('Ctrl / ⌘ + Shift + F9');
  await page.keyboard.press('Control+Shift+f');
  await expect(notificationRow.getByText('已用于「搜索与命令」')).toBeVisible();
  await expect(notification.locator('svg')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(notificationRow.getByText('已用于「撤销 / 重做」')).toBeVisible();
  await page.keyboard.press('Control+Shift+F10');
  await expect(notificationRow.getByText('快捷键服务暂不可用')).toBeVisible();
  const resetNotification = notificationRow.getByRole('button', {
    name: '重置打开通知中心快捷键',
  });
  // The error can render before the save releases the shortcut controls.
  await expect(resetNotification).toBeEnabled();
  await page.keyboard.press('Control+Shift+8');
  await expect(notification).toHaveText('Ctrl / ⌘ + Shift + 8');
  const activeToasts = page.locator('[data-slot="toast"]:not([data-exiting])');
  await expect(activeToasts.getByText('快捷键设置成功', { exact: true })).toBeVisible();
  await page.keyboard.press('Control+Shift+8');
  const panel = page.getByRole('dialog', { name: '通知中心' });
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');

  const home = shortcuts.getByRole('button', { name: /^返回主页，/ });
  await home.click();
  await page.keyboard.press('Tab');
  await expect(home).toHaveText('Ctrl / ⌘ + Alt + A');
  await page.keyboard.press('Control+Alt+a');
  await expect(page.getByRole('heading', { name: '主页', exact: true })).toBeVisible();

  await page.keyboard.press('Control+Alt+s');
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '快捷键', exact: true }).click();
  await expect(notification).toHaveText('Ctrl / ⌘ + Shift + 8');
  await page.reload();
  await expect(notification).toHaveText('Ctrl / ⌘ + Shift + 8');

  const close = shortcuts.getByRole('button', { name: /^关闭当前页面，/ });
  await expect(close).toHaveText('Ctrl / ⌘ + Alt + Q');
  await close.click();
  await page.keyboard.press('Control+Alt+d');
  await expect(close).toHaveText('Ctrl / ⌘ + Alt + D');
  await resetNotification.click();
  await expect(notificationRow.getByText('默认快捷键已用于「关闭当前页面」')).toBeVisible();
  await expect(notification).toHaveText('Ctrl / ⌘ + Shift + 8');

  await shortcuts.getByRole('button', { name: '重置关闭当前页面快捷键' }).click();
  await expect(close).toHaveText('Ctrl / ⌘ + W');
  await resetNotification.focus();
  await page.keyboard.press('Enter');
  await expect(notification).toHaveText('Ctrl / ⌘ + Alt + D');
  await page.reload();
  await expect(close).toHaveText('Ctrl / ⌘ + W');
  await expect(notification).toHaveText('Ctrl / ⌘ + Alt + D');
  await page.keyboard.press('Control+Alt+d');
  await expect(panel).toBeVisible();
});

test('legacy settings links still open their groups in the merged pages', async ({ page }) => {
  for (const [section, menu, group] of [
    ['sidebar', '首页与导航', '导航入口'],
    ['privacy', '隐私与数据安全', '隐私安全'],
    ['permissions', '插件管理', '插件市场与更新'],
  ]) {
    await page.goto(`/settings?section=${section}`);
    const navigation = page.getByRole('navigation', { name: '设置分类' });
    await expect(navigation.getByRole('button', { name: menu, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('region', { name: group, exact: true })).toBeVisible();
  }
});

test('root key viewer copies and exports the complete read-only string and keeps import separate', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await syncFixture(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (value: string) => {
          Object.assign(window, { copiedSample: value });
        },
      },
    });
  });
  await page.goto('/settings?section=privacy');
  const group = page.getByRole('region', { name: '秘钥管理' });
  await expect(
    page.getByRole('region', { name: '隐私与数据安全内容' }).getByRole('heading', { level: 3 }),
  ).toHaveText(['隐私安全', '密码管理', '隐私密码保护范围', '数据安全', '秘钥管理']);
  await expect(group.locator('.setting-row strong')).toHaveText([
    '根秘钥',
    '保护口令',
    '导入根秘钥',
  ]);
  await expect(
    group.locator('#setting-import-recovery-key').getByRole('button', { name: '导入根秘钥' }),
  ).toBeEnabled();
  await group.screenshot({ path: testInfo.outputPath('initial.png'), animations: 'disabled' });
  const sample = 'ISLUNE-RK1-' + Array(18).fill('XXXXX').join('-');
  await group.getByRole('button', { name: '查看秘钥' }).click();
  const viewer = page.getByRole('dialog', { name: '根秘钥', exact: true });
  const key = viewer.getByRole('textbox', { name: '根秘钥' });
  await expect(key).toHaveValue(sample);
  const warning = viewer.getByRole('note');
  await expect(warning).toContainText('请勿将根秘钥上传到任何网站或发送给任何人');
  await expect(warning).toContainText('可以解密你的数据库、同步数据和备份');
  expect(
    await warning.evaluate((node) => {
      const [red, green, blue] = getComputedStyle(node).color.match(/\d+/g)!.map(Number);
      return red > green && red > blue;
    }),
  ).toBe(true);
  await expect(key).not.toBeEditable();
  await expect(key).toHaveCSS('font-size', '16px');
  await expect(viewer.getByRole('button', { name: /导入/ })).toHaveCount(0);
  await viewer.screenshot({
    path: testInfo.outputPath('after-dialog.png'),
    animations: 'disabled',
  });
  await viewer.getByRole('button', { name: '复制根秘钥' }).click();
  expect(await page.evaluate(() => Reflect.get(window, 'copiedSample'))).toBe(sample);
  await viewer.getByRole('button', { name: '保存到文件' }).click();
  await expect(page.getByText('根秘钥已保存，请与备份文件分开保管')).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('test.rootKeyFile', 'old.json'));
  await viewer.getByRole('button', { name: '保存到文件' }).click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('test.legacyKeySaved')))
    .toBe('true');
  await expect(key).toHaveValue(sample);
  await viewer.getByRole('button', { name: '关闭' }).click();
  await group.getByRole('button', { name: '导入根秘钥' }).click();
  const importer = page.getByRole('dialog', { name: '导入根秘钥' });
  const input = importer.getByRole('textbox', { name: '根秘钥' });
  await expect(input).toHaveValue('');
  await input.fill('{"protected":true,"key":"[REDACTED]"}');
  const submit = importer.getByRole('button', { name: '导入根秘钥' });
  await expect(submit).toBeDisabled();
  await importer.getByLabel('保护口令').locator('input').fill('legacy passphrase');
  await submit.click();
  await expect(importer).toHaveCount(0);
  await group.getByRole('button', { name: '导入根秘钥' }).click();
  await expect(input).toHaveValue('');
  await input.fill(sample);
  await submit.click();
  await expect(importer).toHaveCount(0);
});

async function setProtectionPassphrase(page: Page) {
  const group = page.getByRole('region', { name: '秘钥管理' });
  await group.getByRole('button', { name: '设置口令' }).click();
  const dialog = page.getByRole('dialog', { name: '设置保护口令' });
  const phrase = dialog.getByLabel('保护口令', { exact: true }).locator('input');
  const confirm = dialog.getByLabel('确认保护口令').locator('input');
  const save = dialog.getByRole('button', { name: '保存保护口令' });
  await phrase.fill('short');
  await confirm.fill('short');
  await expect(save).toBeDisabled();
  await phrase.fill('sample protection phrase');
  await expect(dialog.getByRole('alert')).toContainText('不一致');
  await expect(save).toBeDisabled();
  await confirm.fill('sample protection phrase');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(group.getByRole('button', { name: '修改口令' })).toBeEnabled();
  await expect(group.getByText('已设置')).toHaveCount(0);
}

test('root key backup links to the passphrase row until enabled and is separate from data backups', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await syncFixture(page);
  await page.goto('/settings?section=sync');
  const backups = page.getByRole('region', { name: '备份设置', exact: true });
  const toggle = backups.getByRole('switch', { name: '云端秘钥备份' });
  const database = backups.getByRole('switch', { name: '自动云端备份', exact: true });
  const link = backups.getByRole('link', { name: '去设置保护口令' });
  await expect(page.getByRole('region', { name: '秘钥管理' })).toHaveCount(0);
  await expect(toggle).toBeDisabled();
  await expect(toggle).not.toBeChecked();
  await expect(link).toHaveCSS('text-decoration-line', 'underline');
  await expect(backups.locator('#setting-cloud-key-backup p > a:last-child')).toHaveText(
    '去设置保护口令',
  );
  await backups.screenshot({ path: testInfo.outputPath('disabled.png'), animations: 'disabled' });
  await link.click();
  await expect(page).toHaveURL(/section=privacy/);
  await expect(page.locator('#setting-protection-passphrase')).toBeInViewport();
  await expect(page.getByRole('button', { name: '设置口令', exact: true })).toBeFocused();
  await setProtectionPassphrase(page);
  const group = page.getByRole('region', { name: '秘钥管理' });
  await expect(page.locator('#setting-protection-passphrase')).not.toHaveAttribute(
    'data-settings-target',
    '',
  );
  await page.mouse.move(0, 0);
  await group.screenshot({ path: testInfo.outputPath('after.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 780, height: 600 });
  await group.screenshot({ path: testInfo.outputPath('compact.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '同步与备份', exact: true }).click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  await expect(database).not.toBeChecked();
  await expect(link).toHaveCount(0);
  await expect(backups.getByText('已完成')).toHaveCount(0);
  await backups.screenshot({ path: testInfo.outputPath('enabled.png'), animations: 'disabled' });
  await toggle.press('Space');
  await expect(toggle).not.toBeChecked();
  await expect(backups).toContainText('已有的云端副本会保留');
  await expect(database).not.toBeChecked();
  await toggle.press('Space');
  await expect(toggle).toBeChecked();
});

test('root key passphrase requires verification before changing or deleting and keeps the root', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await syncFixture(page);
  await page.goto('/settings?section=privacy');
  await setProtectionPassphrase(page);
  const group = page.getByRole('region', { name: '秘钥管理' });
  const edit = group.getByRole('button', { name: '修改口令' });
  const dialog = page.getByRole('dialog', { name: '修改保护口令' });
  const verify = dialog.getByRole('button', { name: '验证口令' });
  const current = dialog.getByLabel('当前保护口令').locator('input');
  const change = dialog.getByLabel('新保护口令', { exact: true }).locator('input');
  const confirm = dialog.getByLabel('确认新保护口令').locator('input');
  const remove = dialog.getByRole('button', { name: '删除口令' });
  await edit.click();
  await expect(remove).toHaveCount(0);
  await expect(change).toHaveCount(0);
  await expect(verify).toBeDisabled();
  await current.fill('a wrong protection phrase');
  await verify.click();
  await expect(dialog.getByRole('alert')).toContainText('当前保护口令不正确');
  await expect(current).toHaveValue('');
  await expect(remove).toHaveCount(0);
  await current.fill('sample protection phrase');
  await verify.click();
  await expect(remove).toBeEnabled();
  await expect(change).toHaveValue('');
  await expect(current).toHaveCount(0);
  await dialog.screenshot({ path: testInfo.outputPath('change.png'), animations: 'disabled' });
  await change.fill('a new protection phrase');
  await confirm.fill('inconsistent protection phrase');
  const save = dialog.getByRole('button', { name: '保存新口令' });
  await expect(save).toBeDisabled();
  await confirm.fill('a new protection phrase');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await edit.click();
  await current.fill('sample protection phrase');
  await verify.click();
  await expect(dialog.getByRole('alert')).toContainText('当前保护口令不正确');
  await current.fill('a new protection phrase');
  await verify.click();
  await remove.click();
  const deleting = page.getByRole('dialog', { name: '删除保护口令？' });
  await expect(deleting).toContainText('本机和当前存储源');
  await deleting.screenshot({ path: testInfo.outputPath('delete.png'), animations: 'disabled' });
  await deleting.getByRole('button', { name: '返回' }).click();
  await expect(remove).toBeEnabled();
  await dialog.getByRole('button', { name: '取消' }).click();
  await edit.click();
  await expect(remove).toHaveCount(0);
  await current.fill('a new protection phrase');
  await verify.click();
  await remove.click();
  await deleting.getByRole('button', { name: '确认删除口令' }).click();
  await expect(group.getByRole('button', { name: '设置口令' })).toBeEnabled();
  await group.getByRole('button', { name: '查看秘钥' }).click();
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue(
    'ISLUNE-RK1-' + Array(18).fill('XXXXX').join('-'),
  );
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();
  await page.getByRole('button', { name: '同步与备份', exact: true }).click();
  await expect(page.getByRole('switch', { name: '云端秘钥备份' })).toBeDisabled();
  await expect(page.getByRole('link', { name: '去设置保护口令' })).toBeVisible();
});

test('root key protection can be set locally before adding a storage source', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await syncFixture(page, false);
  await page.goto('/settings?section=privacy');
  await setProtectionPassphrase(page);
  await page.getByRole('button', { name: '修改口令' }).click();
  const dialog = page.getByRole('dialog', { name: '修改保护口令' });
  await dialog.getByLabel('当前保护口令').locator('input').fill('sample protection phrase');
  await dialog.getByRole('button', { name: '验证口令' }).click();
  await expect(dialog).toContainText('仅修改本机');
  await dialog.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '同步与备份', exact: true }).click();
  await expect(page.locator('#setting-cloud-key-backup')).toContainText('启用存储源后');
  await expect(page.getByRole('switch', { name: '云端秘钥备份' })).toBeChecked();
});

test('sync settings and conflicts appear before backup settings and history', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await syncFixture(page);
  await page.goto('/settings?section=sync');
  const content = page.getByRole('region', { name: '同步与备份内容', exact: true });
  await expect(content.getByRole('heading', { name: '同步与备份', exact: true })).toBeVisible();
  await expect(content.getByRole('heading', { level: 3 })).toHaveText([
    '存储源设置',
    '同步设置',
    '同步状态',
    '需要你决定的冲突',
    '备份设置',
    '备份状态',
    '历史备份',
  ]);
  await expect(content.locator('.setting-group-description')).toHaveCount(0);
  const syncSettings = content.getByRole('region', { name: '同步设置', exact: true });
  const backupSettings = content.getByRole('region', { name: '备份设置', exact: true });
  const autoSync = syncSettings.getByRole('switch', { name: '自动同步', exact: true });
  const autoLocal = backupSettings.getByRole('switch', { name: '自动本地备份', exact: true });
  const autoCloud = backupSettings.getByRole('switch', { name: '自动云端备份', exact: true });
  const syncInterval = syncSettings.getByRole('textbox', { name: '同步间隔（分钟）' });
  const localInterval = backupSettings.getByRole('textbox', { name: '本地备份间隔（小时）' });
  const cloudInterval = backupSettings.getByRole('textbox', { name: '云端备份间隔（小时）' });
  const storageSource = content.getByRole('region', { name: '存储源设置', exact: true });
  await expect(storageSource.getByText('preview', { exact: true })).toBeVisible();
  await expect(storageSource.getByRole('status')).toHaveText('正常');
  await expect(autoSync).not.toBeChecked();
  await expect(autoLocal).toBeChecked();
  await expect(autoCloud).not.toBeChecked();
  await expect(syncInterval).toHaveValue('15');
  await expect(localInterval).toHaveValue('12');
  await expect(cloudInterval).toHaveValue('24');
  await syncInterval.click();
  await expect(syncInterval).toBeFocused();
  await syncInterval.hover();
  await page.mouse.wheel(0, 80);
  await expect(syncInterval).toHaveValue('16');
  await expect(syncInterval).toBeFocused();
  await page.mouse.wheel(0, 80);
  await expect(syncInterval).toHaveValue('17');
  await page.mouse.wheel(0, -80);
  await expect(syncInterval).toHaveValue('16');
  await expect
    .poll(() =>
      page.evaluate(() => ({
        calls: (Reflect.get(window, '__storagePreviewCalls') as string[]).filter(
          (command) => command === 'sync_configure',
        ).length,
        interval: JSON.parse(sessionStorage.getItem('sync.config') ?? '{}').syncIntervalMinutes,
      })),
    )
    .toEqual({ calls: 3, interval: 16 });
  await expect(syncInterval).toBeFocused();
  await expect(
    content.getByRole('region', { name: '同步状态', exact: true }).getByRole('button', {
      name: '立即同步',
    }),
  ).toBeEnabled();
  await expect(
    content
      .getByRole('region', { name: '备份状态', exact: true })
      .locator('.setting-group-panel > .setting-row')
      .first()
      .getByRole('button', { name: '立即备份', exact: true }),
  ).toBeEnabled();
  await storageSource.getByRole('button', { name: '编辑配置' }).click();
  await waitForStorageSheet(page);
  const sheet = page.getByRole('dialog', { name: '编辑存储源' });
  const cancelEdit = sheet.getByRole('button', { name: '取消', exact: true });
  await expect(cancelEdit).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByRole('textbox', { name: /^Endpoint/ })).toHaveValue(
    'https://s3.example.com',
  );
  await expect(sheet.getByRole('textbox', { name: 'Access Key', exact: true })).toHaveValue('');
  await sheet.getByRole('textbox', { name: /^Endpoint/ }).fill('https://changed.example.com');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(backupSettings.getByRole('button', { name: /保存/ })).toHaveCount(0);
  await expect(backupSettings.getByRole('switch', { name: '云端秘钥备份' })).toBeDisabled();
  await mkdir('test-results/settings-groups', { recursive: true });
  await page.screenshot({ path: 'test-results/settings-groups/sync.png', fullPage: true });
  await autoCloud.press('Space');
  await expect(autoCloud).toBeChecked();
  await expect(autoLocal).toBeChecked();
  await cloudInterval.fill('0');
  await cloudInterval.press('Enter');
  await expect(cloudInterval).toHaveAttribute('aria-invalid', 'true');
  await cloudInterval.fill('48');
  await cloudInterval.press('Tab');
  await expect(backupSettings.getByRole('status')).toHaveCount(0);
  const navigation = page.getByRole('navigation', { name: '设置分类' });
  await navigation.getByRole('button', { name: '通用', exact: true }).click();
  await navigation.getByRole('button', { name: '同步与备份', exact: true }).click();
  await expect(autoCloud).toBeChecked();
  await expect(cloudInterval).toHaveValue('48');
  await expect(localInterval).toHaveValue('12');
  await storageSource.getByRole('button', { name: '编辑配置' }).click();
  await waitForStorageSheet(page);
  await expect(cancelEdit).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByRole('textbox', { name: /^Endpoint/ })).toHaveValue(
    'https://s3.example.com',
  );
  await cancelEdit.click();
  await backupSettings.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/settings-groups/backup.png' });
  await page.setViewportSize({ width: 780, height: 600 });
  const viewport = content.locator('.settings-menu-content');
  expect(
    await viewport.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(1);
  for (const interval of [syncInterval, localInterval, cloudInterval]) {
    await expect(interval).toHaveCSS('text-align', 'center');
    const geometry = await interval.evaluate((element) => {
      const control = element.closest('.settings-interval-input')!.getBoundingClientRect();
      const row = element.closest('.setting-row')!.getBoundingClientRect();
      return { width: control.width, rightInset: row.right - control.right };
    });
    expect(geometry.width).toBeLessThanOrEqual(80);
    expect(Math.abs(geometry.rightInset)).toBeLessThanOrEqual(1);
  }
  await backupSettings.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/settings-groups/backup-compact.png' });
});

test('disabled sync interval cannot focus the input or outline the settings panel', async ({
  page,
}) => {
  await syncFixture(page, false);
  await page.goto('/settings?section=sync');
  const row = page.locator('#setting-sync-interval');
  const input = row.getByRole('textbox', { name: '同步间隔（分钟）' });
  const panel = page.locator('.settings-menu-content');
  await expect(input).toHaveValue('15');
  await expect(input).toBeDisabled();
  const buttons = row.getByRole('button');
  await expect(buttons).toHaveCount(2);
  for (const target of [input, buttons.first(), buttons.last()]) {
    await expect(target).toBeDisabled();
    const box = (await target.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 25);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Delete');
    await expect(input).not.toBeFocused();
    await expect(panel).not.toBeFocused();
    await expect(panel).toHaveCSS('outline-style', 'none');
  }
  await expect(input).toHaveValue('15');

  const local = page.locator('#setting-backup-interval');
  const localInput = local.getByRole('textbox', { name: '本地备份间隔（小时）' });
  await localInput.hover();
  await page.mouse.wheel(0, 25);
  await expect(localInput).toHaveValue('12');
  await local.locator('[slot="increment"]').click();
  await expect(localInput).toHaveValue('13');
  await localInput.press('ArrowDown');
  await expect(localInput).toHaveValue('12');
  await localInput.hover();
  await page.mouse.wheel(0, 80);
  await expect(localInput).toHaveValue('13');
  await page.mouse.wheel(0, -80);
  await expect(localInput).toHaveValue('12');
  await localInput.fill('721');
  await localInput.press('Enter');
  await expect(localInput).toHaveAttribute('aria-invalid', 'true');
  await expect(localInput).toHaveAccessibleDescription('请输入 1 到 720 之间的整数。');
  await localInput.press('Escape');
  await expect(localInput).toBeFocused();
  await expect(localInput).toHaveValue('12');
});

test('storage source and region use full rows and compact options without subtitles', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1120, height: 960 });
  await syncFixture(page, false);
  await page.goto('/settings?section=sync');
  await page.getByRole('button', { name: '点击此处立即配置存储源' }).click();
  await waitForStorageSheet(page);
  const add = page.getByRole('dialog', { name: '添加存储源' });
  const source = add.getByRole('group', { name: '存储源', exact: true });
  const region = add.getByRole('group', { name: '存储区域', exact: true });
  const credentials = add.getByRole('region', { name: '访问凭据' });
  const sourceButton = source.getByRole('button');
  const regionButton = region.getByRole('button');
  await expect(sourceButton).toHaveText('请选择存储源');
  await sourceButton.click();
  const aliyun = page.getByRole('option', { name: '阿里云 OSS' });
  await expect(aliyun).toHaveCSS('font-size', '14px');
  await page.screenshot({ path: testInfo.outputPath('sources.png'), animations: 'disabled' });
  await aliyun.click();
  await expect(regionButton).toHaveText('杭州 · cn-hangzhou');
  await expect(add.getByRole('listbox')).toHaveCount(0);
  await expect(region.locator('small, p')).toHaveCount(0);
  await expect(credentials.locator('small, p')).toHaveCount(0);
  await expect(add.getByText(/https:\/\//)).toHaveCount(0);
  const form = (await add.locator('form').boundingBox())!;
  const sourceBox = (await sourceButton.boundingBox())!;
  const regionBox = (await regionButton.boundingBox())!;
  expect(sourceBox.width).toBeCloseTo(form.width, 0);
  expect(regionBox.width).toBeCloseTo(form.width, 0);
  expect(regionBox.y).toBeGreaterThan(sourceBox.y + sourceBox.height);
  for (const item of [
    source.getByText('存储源', { exact: true }),
    sourceButton,
    sourceButton.getByText('阿里云 OSS'),
    regionButton.getByText('杭州 · cn-hangzhou'),
    add.getByRole('textbox', { name: '配置名称' }),
    credentials.getByRole('heading'),
    credentials.getByRole('textbox', { name: 'Access Key' }),
    credentials.getByLabel('Secret Key').locator('input'),
    add.getByRole('button', { name: '保存配置', exact: true }),
  ]) {
    await expect(item).toHaveCSS('font-size', '14px');
  }
  await add.screenshot({ path: testInfo.outputPath('aliyun.png'), animations: 'disabled' });
  await regionButton.click();
  const shanghai = page.getByRole('option', { name: /上海/ });
  await expect(shanghai).toHaveCSS('font-size', '14px');
  await shanghai.click();
  await expect(regionButton).toHaveText('上海 · cn-shanghai');
});

test('Bitiful S4 is first and only needs the bucket and subaccount keys', async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 600 });
  await syncFixture(page, false);
  await page.goto('/settings');
  await page.getByRole('combobox', { name: '搜索设置' }).fill('缤纷云 S4');
  await page.getByRole('option', { name: /存储源设置/ }).click();
  const group = page.getByRole('region', { name: '存储源设置' });
  await group.getByRole('button', { name: '点击此处立即配置存储源' }).click();
  await waitForStorageSheet(page);
  const add = page.getByRole('dialog', { name: '添加存储源' });
  const provider = add.getByRole('button', { name: '存储源' });
  await provider.click();
  const first = page.getByRole('option').first();
  await expect(first).toHaveText('缤纷云 S4');
  await expect(first).toBeInViewport({ ratio: 1 });
  await first.click();
  await expect(add.getByRole('textbox', { name: '配置名称' })).toHaveValue('缤纷云 S4');
  await expect(add.getByText(/s3\.bitiful\.net|凭据仅保存在此设备上/)).toHaveCount(0);
  await expect(add.getByRole('button', { name: '存储区域' })).toHaveCount(0);
  await expect(add.getByRole('textbox', { name: 'Endpoint' })).toHaveCount(0);
  await expect(add.getByRole('switch')).toHaveCount(0);
  await add.getByRole('textbox', { name: '存储桶（Bucket）' }).fill('demo-vault');
  await add.getByRole('textbox', { name: 'Access Key' }).fill('demo-access');
  await add.getByLabel('Secret Key').locator('input').fill('demo-secret');
  const save = add.getByRole('button', { name: '保存配置', exact: true });
  await expect(save).toBeInViewport({ ratio: 1 });
  await save.click();
  await expect(group.getByText('缤纷云 S4', { exact: true })).toBeVisible();
  const config = await page.evaluate(() => JSON.parse(sessionStorage.getItem('sync.config')!));
  expect(config).toMatchObject({
    endpoint: 'https://s3.bitiful.net',
    bucket: 'demo-vault',
    region: 'cn-east-1',
    pathStyle: false,
  });
  for (const field of ['provider', 'accountId', 'accessKey', 'secretKey']) {
    expect(config).not.toHaveProperty(field);
  }
  await page.reload();
  await group.getByRole('button', { name: '编辑配置' }).click();
  await waitForStorageSheet(page);
  const edit = page.getByRole('dialog', { name: '编辑存储源' });
  const editProvider = edit.getByRole('button', { name: '存储源' });
  const accessKey = edit.getByRole('textbox', { name: 'Access Key' });
  const secretKey = edit.getByLabel('Secret Key').locator('input');
  await expect(editProvider).toHaveText('缤纷云 S4');
  await expect(accessKey).toHaveValue('');
  await expect(secretKey).toHaveValue('');
  await expect(accessKey).toHaveAttribute('placeholder', '留空沿用原值');
  await expect(secretKey).toHaveAttribute('placeholder', '留空沿用原值');
  await editProvider.click();
  await page.getByRole('option', { name: '腾讯云 COS' }).click();
  await expect(edit.getByPlaceholder('带 APPID 的完整桶名')).toBeVisible();
  await expect(accessKey).not.toHaveAttribute('placeholder', '留空沿用原值');
  await expect(accessKey).toHaveJSProperty('required', true);
  await expect(secretKey).toHaveJSProperty('required', true);
  // Escape belongs to the listbox until the selection animation returns focus to the trigger.
  await expect(edit.getByRole('listbox', { includeHidden: true })).toHaveCount(0);
  await expect(editProvider).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(edit).toHaveCount(0);
  await expect(group.getByText('缤纷云 S4', { exact: true })).toBeVisible();
});

test('changing storage regions updates endpoints and switching providers clears credentials', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 780, height: 600 });
  await syncFixture(page, false);
  await page.goto('/settings?section=sync');
  await page.getByRole('button', { name: '点击此处立即配置存储源' }).click();
  await waitForStorageSheet(page);
  const add = page.getByRole('dialog', { name: '添加存储源' });
  const provider = add.getByRole('button', { name: '存储源' });
  const region = add.getByRole('button', { name: '存储区域' });
  const name = add.getByRole('textbox', { name: '配置名称' });
  const bucket = add.getByRole('textbox', { name: '存储桶（Bucket）' });
  const accessKey = add.getByRole('textbox', { name: 'Access Key' });
  const secretKey = add.getByLabel('Secret Key').locator('input');
  await provider.press('Enter');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(provider).toHaveText('七牛云 Kodo');
  await expect(provider).toBeFocused();
  await expect(name).toHaveValue('七牛云 Kodo');
  await expect(bucket).toHaveAttribute('placeholder', /S3 空间名/);
  const body = add.locator('.islune-sheet-body');
  await expect(body).toHaveJSProperty('scrollHeight', await body.evaluate((el) => el.clientHeight));
  await region.click();
  await page.getByRole('option', { name: /广东/ }).click();
  await expect(region).toHaveText('华南 · 广东 · cn-south-1');
  await name.fill('我的备份');
  await bucket.fill('qiniu-vault');
  await accessKey.fill('demo-access');
  await secretKey.fill('demo-secret');
  await provider.click();
  await page.getByRole('option', { name: '阿里云 OSS' }).click();
  await expect(name).toHaveValue('我的备份');
  await expect(bucket).toHaveValue('');
  await expect(accessKey).toHaveValue('');
  await expect(secretKey).toHaveValue('');
  await expect(region).toHaveText('杭州 · cn-hangzhou');
  await region.click();
  await page.getByRole('option', { name: /上海/ }).click();
  await expect(region).toHaveText('上海 · cn-shanghai');
  await bucket.fill('aliyun-vault');
  await accessKey.fill('test-access');
  await secretKey.fill('test-secret');
  await add.getByRole('button', { name: '保存配置', exact: true }).click();
  await expect(add).toHaveCount(0);
  expect(
    await page.evaluate(() => JSON.parse(sessionStorage.getItem('sync.config')!)),
  ).toMatchObject({
    endpoint: 'https://s3.oss-cn-shanghai.aliyuncs.com',
    region: 'cn-shanghai',
    pathStyle: false,
    storageSourceName: '我的备份',
    bucket: 'aliyun-vault',
  });
});

test('R2 needs a valid account ID and reopens the matching account', async ({ page }) => {
  await syncFixture(page, false);
  await page.goto('/settings?section=sync');
  await page.getByRole('button', { name: '点击此处立即配置存储源' }).click();
  await waitForStorageSheet(page);
  const add = page.getByRole('dialog', { name: '添加存储源' });
  await add.getByRole('button', { name: '存储源' }).click();
  await page.getByRole('option', { name: 'Cloudflare R2' }).click();
  const account = add.getByRole('textbox', { name: '账户 ID' });
  const save = add.getByRole('button', { name: '保存配置', exact: true });
  await account.fill('invalid');
  await add.getByRole('textbox', { name: '存储桶（Bucket）' }).fill('demo-vault');
  await add.getByRole('textbox', { name: 'Access Key' }).fill('test-access');
  await add.getByLabel('Secret Key').locator('input').fill('test-secret');
  await save.click();
  await expect(add.getByRole('alert')).toContainText('32 位');
  expect(await page.evaluate(() => sessionStorage.getItem('sync.config'))).toBeNull();
  const id = '0123456789abcdef0123456789abcdef';
  await account.fill(id);
  await expect(add.getByRole('alert')).toHaveCount(0);
  await save.click();
  await expect(add).toHaveCount(0);
  expect(
    await page.evaluate(() => JSON.parse(sessionStorage.getItem('sync.config')!)),
  ).toMatchObject({
    region: 'auto',
    endpoint: `https://${id}.r2.cloudflarestorage.com`,
    pathStyle: true,
  });
  await page.getByRole('button', { name: '编辑配置' }).click();
  await waitForStorageSheet(page);
  const edit = page.getByRole('dialog', { name: '编辑存储源' });
  const currentAccount = edit.getByRole('textbox', { name: '账户 ID' });
  const accessKey = edit.getByRole('textbox', { name: 'Access Key' });
  await expect(currentAccount).toHaveValue(id);
  await expect(accessKey).toHaveJSProperty('required', false);
  await currentAccount.fill('a'.repeat(32));
  await expect(accessKey).toHaveJSProperty('required', true);
  await expect(edit.getByLabel('Secret Key').locator('input')).toHaveJSProperty('required', true);
  await expect(accessKey).not.toHaveAttribute('placeholder', '留空沿用原值');
});

test('storage source can be added, verified, disabled, enabled and deleted', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await syncFixture(page, false);
  await page.goto('/settings');
  await page.getByRole('combobox', { name: '搜索设置' }).fill('Access Key');
  await page.getByRole('option', { name: /存储源设置/ }).click();
  const group = page.getByRole('region', { name: '存储源设置' });
  const sync = page.getByRole('button', { name: '立即同步' });
  const history = page.getByRole('button', { name: '查看云端备份' });
  const autoCloud = page.getByRole('switch', { name: '自动云端备份', exact: true });
  const cloudInterval = page.getByRole('textbox', { name: '云端备份间隔（小时）' });
  const autoLocal = page.getByRole('switch', { name: '自动本地备份', exact: true });
  const setup = group.getByRole('button', { name: '点击此处立即配置存储源' });
  await expect(group.getByText(/当前还未添加任何存储源/)).toHaveCSS('text-align', 'center');
  await expect(group.getByRole('heading')).toHaveCSS('text-align', 'start');
  await expect(setup).toHaveCSS('border-top-width', '0px');
  await expect(setup).toHaveClass(/button--ghost/);
  await expect(setup).toHaveCSS('box-shadow', 'none');
  await expect(setup).toBeFocused();
  await expect(sync).toBeDisabled();
  await expect(history).toBeDisabled();
  await expect(autoCloud).toBeDisabled();
  await expect(cloudInterval).toBeDisabled();
  await expect(autoLocal).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('empty.png'), animations: 'disabled' });
  await setup.hover();
  const setupBounds = (await setup.boundingBox())!;
  await page.mouse.down();
  await expect(setup).toHaveAttribute('data-pressed', 'true');
  await expect(setup).toHaveCSS('transform', 'none');
  expect((await setup.boundingBox())!.y).toBeCloseTo(setupBounds.y, 1);
  await page.mouse.up();
  await waitForStorageSheet(page);
  const add = page.getByRole('dialog', { name: '添加存储源' });
  const bucketNotice = add.getByText(/^首次配置同步时/);
  await expect(add.getByRole('button', { name: '取消', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(add.getByRole('button', { name: '保存配置', exact: true })).toBeDisabled();
  await expect(add.getByRole('textbox', { name: '配置名称' })).toHaveCount(0);
  await expect(bucketNotice).toHaveCount(0);
  const providerOnlyHeight = (await add.boundingBox())!.height;
  await expect(add.locator('.islune-sheet-body')).toHaveJSProperty(
    'scrollHeight',
    await add.locator('.islune-sheet-body').evaluate((body) => body.clientHeight),
  );
  const provider = add.getByRole('button', { name: '存储源' });
  await expect(provider).toBeInViewport({ ratio: 1 });
  await expect(provider).toHaveText('请选择存储源');
  await provider.click();
  const objectStorage = page.getByRole('option', { name: '自定义 S3（含 MinIO）' });
  await expect(objectStorage).toBeInViewport({ ratio: 1 });
  await objectStorage.click();
  const sourceName = add.getByRole('textbox', { name: '配置名称' });
  const bucket = add.getByRole('textbox', { name: '存储桶（Bucket）' });
  await expect(bucketNotice).toBeVisible();
  await expect(bucketNotice).toHaveCSS('font-size', '14px');
  await expect(add.getByRole('textbox', { name: 'Region' })).toHaveValue('us-east-1');
  await expect(add.getByRole('switch', { name: 'Path-style 地址' })).toBeChecked();
  await add.getByRole('textbox', { name: 'Endpoint' }).fill('http://127.0.0.1:9000');
  expect((await bucketNotice.boundingBox())!.y).toBeGreaterThan((await bucket.boundingBox())!.y);
  await sourceName.fill('我的云备份');
  await bucket.fill('personal-backups');
  await expect(add.getByLabel('存储路径前缀')).toHaveCount(0);
  const credentials = add.getByRole('region', { name: '访问凭据' });
  const accessKey = credentials.getByRole('textbox', { name: 'Access Key', exact: true });
  await expect(accessKey).toHaveCSS('font-size', '14px');
  await accessKey.fill('test-access');
  await credentials.getByLabel('Secret Key').locator('input').fill('test-secret');
  await page.setViewportSize({ width: 780, height: 600 });
  await waitForStorageSheet(page);
  expect((await add.boundingBox())!.height).toBeGreaterThan(providerOnlyHeight);
  await page.screenshot({ path: testInfo.outputPath('sheet-compact.png'), animations: 'disabled' });
  await add.getByRole('button', { name: '保存配置', exact: true }).click();
  await expect(add).toHaveCount(0);
  await expect(group.getByText('我的云备份')).toBeVisible();
  await expect(group.getByRole('status')).toHaveText('未验证');
  const verifySource = group.getByRole('button', { name: '验证', exact: true });
  const enableSource = group.getByRole('button', { name: '启用', exact: true });
  const disableSource = group.getByRole('button', { name: '停用', exact: true });
  const autoSync = page.getByRole('switch', { name: '自动同步', exact: true });
  await expect(group.getByText(/已停用/)).toBeVisible();
  await expect(group.getByText(/首次同步完成后自动启用/)).toBeVisible();
  await expect(enableSource).toBeDisabled();
  await expect(sync).toBeDisabled();
  await expect(autoCloud).toBeDisabled();
  await expect(cloudInterval).toBeDisabled();
  // Hold completion until the in-progress assertions have observed the inactive source.
  await page.evaluate(() => {
    Object.assign(window, {
      __firstSync: new Promise<void>((resolve) =>
        window.addEventListener('complete-first-sync', () => resolve(), { once: true }),
      ),
    });
  });
  await verifySource.click();
  const flow = page.getByRole('dialog', { name: '验证存储源' });
  await expect(flow.getByText('正在验证配置，请稍候')).toBeVisible();
  await expect(flow.locator('.dialog-footer')).toBeHidden();
  await expect(flow.getByRole('progressbar', { name: '验证连接' })).not.toHaveAttribute(
    'aria-valuenow',
  );
  await expect(flow.getByRole('progressbar', { name: '同步云端数据' })).toBeVisible();
  expect(
    await page.evaluate(
      () => JSON.parse(sessionStorage.getItem('sync.config')!).storageSourceEnabled,
    ),
  ).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new Event('complete-first-sync')));
  await expect(flow.getByRole('heading', { name: '首次同步完成' })).toBeVisible();
  await expect(flow.locator('.dialog-footer')).toHaveCSS('border-top-width', '1px');
  await flow.getByRole('button', { name: '设置保护口令' }).click();
  await flow.getByLabel('保护口令', { exact: true }).locator('input').fill('test recovery phrase');
  await flow
    .getByLabel('确认保护口令', { exact: true })
    .locator('input')
    .fill('test recovery phrase');
  await flow.getByRole('button', { name: '保存保护口令' }).click();
  await expect(flow.getByRole('heading', { name: '保护口令已设置' })).toBeVisible();
  await flow.getByRole('button', { name: '完成', exact: true }).click();
  await expect(group.getByRole('status')).toHaveText('正常');
  await expect(verifySource).toHaveCount(0);
  await expect(sync).toBeEnabled();
  await expect(autoSync).toBeChecked();
  await expect(autoCloud).toBeEnabled();
  await expect(cloudInterval).toBeEnabled();
  await autoCloud.press('Space');
  await expect(autoCloud).toBeChecked();

  const edit = page.getByRole('dialog', { name: '编辑存储源' });
  const verify = edit.getByRole('button', { name: '保存并验证配置' });
  await group.getByRole('button', { name: '编辑配置' }).click();
  await waitForStorageSheet(page);
  await expect(verify).toHaveCount(0);
  await expect(edit.getByLabel('Secret Key').locator('input')).toHaveValue('');
  await edit.getByRole('textbox', { name: /^Endpoint/ }).fill('https://offline.example.com');
  await expect(verify).toBeInViewport({ ratio: 1 });
  await verify.click();
  await expect(edit).toHaveCount(0);
  await expect(flow.getByRole('alert')).toContainText('对象存储请求失败');
  await expect(flow.locator('.dialog-footer')).toHaveCSS('border-top-width', '1px');
  await expect(flow.getByRole('progressbar', { name: '验证连接' })).toBeVisible();
  await flow.getByRole('button', { name: '关闭', exact: true }).last().click();
  await expect(group.getByRole('status')).toHaveText('连接失败');
  await expect(group.getByText('对象存储请求失败')).toBeVisible();
  await expect(enableSource).toBeDisabled();
  await expect(sync).toBeDisabled();
  await expect(autoCloud).toBeDisabled();
  await expect(cloudInterval).toBeDisabled();
  await expect(verifySource).toBeEnabled();
  await group.getByRole('button', { name: '编辑配置' }).click();
  await waitForStorageSheet(page);
  await expect(verify).toBeInViewport({ ratio: 1 });
  await edit.getByRole('textbox', { name: /^Endpoint/ }).fill('https://s3.example.com');
  await verify.click();
  await expect(flow.getByRole('heading', { name: '首次同步完成' })).toBeVisible();
  await flow.getByRole('button', { name: '完成', exact: true }).click();
  await expect(group.getByRole('status')).toHaveText('正常');
  await expect(page.locator('.storage-source-sheet')).toHaveCount(0);
  await expect(sync).toBeEnabled();
  await expect(autoSync).toBeChecked();
  await page.screenshot({
    path: testInfo.outputPath('configured-compact.png'),
    animations: 'disabled',
  });

  await expect(disableSource).toHaveCSS('color', 'rgb(200, 70, 80)');
  await disableSource.click();
  const pause = page.getByRole('dialog', { name: '停用存储源？' });
  await expect(pause.getByText(/暂停同步和云端备份/)).toBeVisible();
  await pause.getByRole('button', { name: '取消', exact: true }).click();
  await expect(sync).toBeEnabled();
  await disableSource.click();
  await pause.getByRole('button', { name: '确认停用', exact: true }).click();
  await expect(group.getByText(/已停用/)).toBeVisible();
  await expect(sync).toBeDisabled();
  await expect(autoSync).not.toBeChecked();
  await expect(history).toBeDisabled();
  await expect(autoCloud).toBeDisabled();
  await expect(autoCloud).not.toBeChecked();
  await expect(cloudInterval).toBeDisabled();
  await expect(page.getByRole('button', { name: '立即备份' })).toBeEnabled();
  await page.reload();
  await expect(group.getByRole('status')).toHaveText('正常');
  await expect(sync).toBeDisabled();
  await enableSource.click();
  await expect(sync).toBeEnabled();
  await expect(history).toBeEnabled();
  await expect(autoSync).toBeChecked();
  await expect(autoCloud).toBeChecked();
  await expect(cloudInterval).toBeEnabled();

  const deleteSource = group.getByRole('button', { name: '删除', exact: true });
  const remove = page.getByRole('dialog', { name: '删除存储源？' });
  await deleteSource.click();
  await expect(remove.getByText(/配置和凭据/)).toBeVisible();
  await remove.getByRole('button', { name: '取消', exact: true }).click();
  await expect(group.getByText('我的云备份')).toBeVisible();
  await deleteSource.click();
  await remove.getByRole('button', { name: '确认删除', exact: true }).click();
  await expect(setup).toBeVisible();
  await expect(autoSync).not.toBeChecked();
  await expect(sync).toBeDisabled();
  await expect(autoCloud).toBeDisabled();
  await expect(cloudInterval).toBeDisabled();
  await expect(autoLocal).toBeChecked();
  await page.reload();
  await expect(setup).toBeVisible();
});

test('storage verification can use a protection passphrase without submitting pasted root key text', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 800, height: 670 });
  await syncFixture(page);
  await page.goto('/settings?section=sync');
  await page.getByRole('button', { name: '编辑配置' }).click();
  await waitForStorageSheet(page);
  const edit = page.getByRole('dialog', { name: '编辑存储源' });
  await edit.getByRole('textbox', { name: /^Endpoint/ }).fill('https://existing.example.com');
  await edit.getByRole('button', { name: '保存并验证配置' }).click();
  const flow = page.getByRole('dialog', { name: '验证存储源' });
  const key = flow.getByRole('textbox', { name: '根秘钥' });
  await expect(key).toBeVisible();
  await flow.screenshot({ path: testInfo.outputPath('verification.png'), animations: 'disabled' });
  await key.fill('{"protected":true,"key":"[REDACTED]"}');
  const password = flow.getByLabel('保护口令', { exact: true }).locator('input');
  await expect(password).toBeVisible();
  await expect(flow.getByRole('button', { name: '验证根秘钥' })).toBeDisabled();
  await password.fill('old sample');
  await flow.getByRole('button', { name: '使用保护口令' }).click();
  await expect(key).toHaveCount(0);
  await expect(password).toHaveValue('');
  await password.fill('sample protection phrase');
  await flow.getByRole('button', { name: '验证保护口令' }).click();
  await expect(flow.getByRole('heading', { name: '根秘钥已验证。现在同步数据？' })).toBeVisible();
});

test('existing storage validates the root key and syncs in the same dialog', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 800, height: 670 });
  await syncFixture(page);
  await page.goto('/settings?section=sync');
  await page.getByRole('button', { name: '编辑配置' }).click();
  await waitForStorageSheet(page);
  const edit = page.getByRole('dialog', { name: '编辑存储源' });
  await edit.getByRole('textbox', { name: /^Endpoint/ }).fill('https://existing.example.com');
  await edit.getByRole('button', { name: '保存并验证配置' }).click();
  const flow = page.getByRole('dialog', { name: '验证存储源' });
  await expect(flow.getByText(/查看秘钥/)).toBeVisible();
  await expect(flow.getByRole('button', { name: '关闭', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(flow).toBeVisible();
  await expect(flow.locator('.dialog-footer')).toHaveCSS('border-top-width', '0px');
  await flow.getByRole('textbox', { name: '根秘钥' }).fill('wrong-key');
  await flow.getByRole('button', { name: '验证根秘钥' }).click();
  await expect(flow.getByRole('alert')).toContainText('根秘钥不匹配');
  await flow.getByRole('button', { name: '重试' }).click();
  const key = flow.getByRole('textbox', { name: '根秘钥' });
  await expect(key).toHaveAttribute('placeholder', /^ISLUNE-RK1-/);
  await key.fill('  ISLUNE-RK1-' + Array(18).fill('XXXXX').join('-') + '  ');
  await flow.getByRole('button', { name: '验证根秘钥' }).click();
  await expect(flow.getByRole('heading', { name: '根秘钥已验证。现在同步数据？' })).toBeVisible();
  await page.evaluate(() =>
    (window as Window & { __warnStorageExit: () => void }).__warnStorageExit(),
  );
  await expect(flow.getByRole('alert')).toContainText('强制退出会中断迁移或首次同步');
  await expect(flow.locator('.dialog-footer')).toHaveCSS('border-top-width', '0px');
  await flow.getByRole('button', { name: '立即同步' }).click();
  await expect(flow.getByRole('status')).toContainText('正在尝试从快照同步（方式A）');
  await expect(flow.getByRole('status')).toContainText('正在尝试从备份同步（方式B）');
  await expect(flow.getByRole('note')).toContainText('存储服务商可能按请求计费');
  await expect(flow.getByRole('status')).toContainText('同步云端数据（方式C）');
  await expect(flow.getByRole('status')).toContainText('52/1123');
  await expect(flow.getByRole('progressbar')).toHaveAttribute('aria-valuemin', '0');
  await flow.screenshot({ path: test.info().outputPath('sync-method-c.png') });
  await expect(flow.getByRole('heading', { name: '首次同步完成' })).toBeVisible();
  await expect(flow.getByRole('alert')).toHaveCount(0);
  await flow.getByRole('button', { name: '完成', exact: true }).click();
  await expect(page.getByRole('switch', { name: '自动同步', exact: true })).toBeChecked();
});

test('storage migration resumes the dialog and lists the old database', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await syncFixture(page);
  await page.addInitScript(() => Object.assign(window, { __ISLUNE_STORAGE_ADOPTION__: true }));
  await page.goto('/');
  const flow = page.getByRole('dialog', { name: '验证存储源' });
  await expect(page).toHaveURL(/\/settings\?section=sync$/);
  await expect(flow.getByRole('heading', { name: '首次同步完成' })).toBeVisible();
  await flow.getByRole('button', { name: '完成', exact: true }).click();
  await expect(page.getByRole('switch', { name: '自动同步', exact: true })).toBeChecked();
  await page
    .getByRole('navigation', { name: '设置分类' })
    .getByRole('button', { name: '数据管理' })
    .click();
  await expect(page.getByRole('region', { name: '迁移保留的旧数据库' })).toContainText(
    '还有 6 天自动删除',
  );
});

async function enableDeveloperPreview(page: Page) {
  const mode = page.getByRole('switch', { name: '开发者模式' });
  const preview = page.getByRole('switch', { name: '仅预演设置动效' });
  await expect(mode).toBeEnabled();
  await mode.press('Space');
  await expect(preview).toBeEnabled();
  await preview.press('Space');
  await expect(preview).toBeChecked();
}

test('developer mode previews partial plugin update, retry, and restart', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await syncFixture(page, false);
  await page.goto('/settings?section=about&page=developer');
  await enableDeveloperPreview(page);
  await page.getByRole('button', { name: '部分失败', exact: true }).click();
  const pending = page.getByRole('dialog', { name: '插件需要更新', exact: true });
  await expect(pending.getByText('更新后需要重启 Islune，可展开查看更新日志。')).toBeVisible();
  const libraryLog = pending.locator('details').filter({ hasText: '示例资料库' });
  const opener = libraryLog.getByText('更新日志', { exact: true });
  const arrow = opener.locator('svg');
  await expect(opener).toHaveCSS('text-decoration-line', 'none');
  await expect(arrow).toHaveCSS('transform', 'none');
  await opener.click();
  await expect(arrow).toHaveCSS('transform', /^matrix\(-1,/);
  await expect(libraryLog.getByRole('heading', { name: '新增', exact: true })).toBeVisible();
  const labelColor = await opener.evaluate((label) => getComputedStyle(label).color);
  const logStyle = await libraryLog.evaluate((details) => {
    const heading = details.querySelector('h4')!;
    const listItem = details.querySelector('li')!;
    const text = document.createRange();
    text.selectNodeContents(heading);
    const headingTextStart = text.getBoundingClientRect().left;
    text.selectNodeContents(listItem);
    return {
      marker: getComputedStyle(listItem, '::marker').color,
      groupIndent: heading.getBoundingClientRect().left - details.getBoundingClientRect().left,
      itemIndent: text.getBoundingClientRect().left - headingTextStart,
    };
  });
  expect(logStyle.marker).toBe(labelColor);
  expect(logStyle.groupIndent).toBeGreaterThanOrEqual(24);
  expect(logStyle.itemIndent).toBeGreaterThanOrEqual(23);
  await expect(libraryLog.getByRole('heading', { name: '其他', exact: true })).toHaveCount(0);
  const studioLog = pending.locator('details').filter({ hasText: '示例工作室' });
  await studioLog.getByText('更新日志', { exact: true }).click();
  await expect(studioLog.getByRole('heading', { name: '修复', exact: true })).toBeVisible();
  await expect(studioLog.getByRole('heading', { name: '新增', exact: true })).toHaveCount(0);
  await expect(pending.getByText('无', { exact: true })).toHaveCount(0);
  const update = pending.getByRole('button', { name: '立即更新' });
  await expect(update).toHaveClass(/button--outline/);
  await expect(update).toHaveAttribute('data-outline-tone', 'accent');
  await expect(pending.getByRole('button', { name: '稍后更新' })).toHaveClass(/button--outline/);
  await update.click();
  const working = page.getByRole('dialog', { name: '正在更新插件' });
  const download = working.getByRole('progressbar', { name: '示例资料库 · 正在下载' });
  await expect(download).toBeVisible();
  const headingColor = await working
    .getByRole('heading')
    .evaluate((heading) => getComputedStyle(heading).color);
  await expect(working.locator('.catalog-update-meta').first()).toHaveCSS('color', headingColor);
  await expect
    .poll(() =>
      download.evaluate((element) => {
        const value = Number(element.getAttribute('aria-valuenow'));
        const track = element.querySelector('[data-slot="progress-bar-track"]')!;
        const fill = element.querySelector('[data-slot="progress-bar-fill"]')!;
        const transition = parseFloat(getComputedStyle(fill).transitionDuration);
        const expectedWidth = (track.getBoundingClientRect().width * value) / 100;
        return (
          value > 0 &&
          transition < 0.001 &&
          Math.abs(fill.getBoundingClientRect().width - expectedWidth) < 1
        );
      }),
    )
    .toBe(true);
  await expect(working.locator('.catalog-update-percent .storage-rolling-value')).toHaveCount(0);
  const failed = page.getByRole('dialog', { name: '部分插件更新失败' });
  await failed.getByRole('button', { name: '重试失败项' }).click();
  await expect(failed).toBeVisible({ timeout: 12_000 });
  await failed.getByRole('button', { name: '继续' }).click();
  const finished = page.getByRole('dialog', { name: '部分插件更新成功' });
  await expect(finished).toContainText('自动重启');
  await expect(finished).toContainText('保留原版本');
  await expect(finished).toContainText('示例工作室');
  const restart = finished.getByRole('button', { name: /^立即重启.*\d+ 秒/ });
  await expect(restart).toHaveClass(/button--outline/);
  await restart.click();
  await expect(page.getByRole('dialog', { name: '重启预演完成' })).toBeVisible();
});

test('plugin update preview rolls the percentage beside the bar and restarts at zero', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 460, height: 620 });
  await syncFixture(page, false);
  await page.goto('/settings?section=about&page=developer');
  await enableDeveloperPreview(page);
  await page.getByRole('button', { name: '成功', exact: true }).click();
  await page.getByRole('button', { name: '立即更新' }).click();

  const working = page.getByRole('dialog', { name: '正在更新插件' });
  const download = working.getByRole('progressbar', { name: '示例资料库 · 正在下载' });
  await expect(download).toBeVisible();
  const row = working.locator('.catalog-update-row').filter({ hasText: '示例资料库' });
  const rollingOnes = row.locator('.storage-digit:last-child [data-roll-in]');
  await expect(rollingOnes).not.toHaveCount(0);
  const placement = await row.evaluate((element) => {
    const name = element.querySelector('strong')!.getBoundingClientRect();
    const track = element
      .querySelector('[data-slot="progress-bar-track"]')!
      .getBoundingClientRect();
    const percent = element.querySelector('.catalog-update-percent')!.getBoundingClientRect();
    return {
      width: track.width,
      nameToTrack: track.left - name.right,
      trackToPercent: percent.left - track.right,
    };
  });
  expect(placement.width).toBeGreaterThan(40);
  expect(placement.nameToTrack).toBeGreaterThan(0);
  expect(placement.trackToPercent).toBeGreaterThan(0);
  await expect(working.getByRole('progressbar', { name: '示例资料库 · 正在安装' })).toBeVisible();
  await expect(rollingOnes).not.toHaveCount(0);

  const finished = page.getByRole('dialog', { name: '插件更新成功' });
  const restart = finished.getByRole('button', { name: /立即重启/ });
  await expect(restart).toHaveAccessibleName('立即重启（15 秒）');
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 200));
  await page.clock.fastForward(1_000);
  await expect(restart).toHaveAccessibleName('立即重启（14 秒）');
  const seconds = restart.locator('.catalog-update-countdown-number');
  await expect(seconds).toHaveText('14');
  await expect(seconds.locator('*')).toHaveCount(0);
  await expect(seconds).toHaveCSS('animation-name', 'none');
  await page.clock.fastForward(4_000);
  await expect(restart).toHaveAccessibleName('立即重启（10 秒）');
  await expect(seconds).toHaveText('10');
  const twoDigitWidth = (await restart.boundingBox())!.width;
  await expect(seconds).toHaveCSS('transition-duration', '0.18s');
  await page.clock.fastForward(1_000);
  await expect(restart).toHaveAccessibleName('立即重启（9 秒）');
  await expect(seconds).toHaveText('9');
  await expect
    .poll(async () => twoDigitWidth - (await restart.boundingBox())!.width)
    .toBeGreaterThan(4);
  await page.clock.fastForward(9_000);
  await expect(page.getByRole('dialog', { name: '重启预演完成' })).toBeVisible();
});

test('developer mode previews verification without saving or calling storage', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 780, height: 600 });
  await syncFixture(page, false);
  await page.goto('/settings?section=about&page=developer');
  const launcher = page.getByRole('button', { name: '预演验证', exact: true });
  await expect(launcher).toBeDisabled();
  await enableDeveloperPreview(page);
  await expect(launcher).toBeEnabled();
  await launcher.click();

  const flow = page.getByRole('dialog', { name: '验证存储源（预演）' });
  await flow.getByRole('textbox', { name: '根秘钥' }).fill('wrong-demo-value');
  await flow.getByRole('button', { name: '验证根秘钥' }).click();
  await expect(flow.getByRole('alert')).toContainText('演示根秘钥不匹配');
  await flow.getByRole('button', { name: '重试' }).click();
  await flow.getByRole('button', { name: '填入演示值' }).click();
  await flow.getByRole('button', { name: '验证根秘钥' }).click();
  await expect(flow.getByRole('heading', { name: '如何处理本地数据？' })).toBeVisible();
  await expect(flow.getByRole('button', { name: '舍弃本地数据' })).toBeInViewport({ ratio: 1 });
  await expect(flow.getByRole('button', { name: '合并并同步' })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath('storage-adoption-choice.png') });
  await flow.getByRole('button', { name: '合并并同步' }).click();
  await expect(flow.locator('[role="progressbar"][aria-valuenow]')).toBeVisible();
  await expect(flow.getByRole('heading', { name: '首次同步完成' })).toBeVisible();
  await expect(flow.getByText(/还有 2 条记录需要你选择版本/)).toBeVisible();
  await flow.getByRole('button', { name: '完成', exact: true }).click();

  await page
    .getByRole('navigation', { name: '设置分类' })
    .getByRole('button', { name: '同步与备份' })
    .click();
  await page.getByRole('button', { name: '点击此处立即配置存储源' }).click();
  await waitForStorageSheet(page);
  const add = page.getByRole('dialog', { name: '添加存储源' });
  await add.getByRole('button', { name: '存储源' }).click();
  await page.getByRole('option', { name: '缤纷云 S4' }).click();
  await add.getByRole('textbox', { name: '配置名称' }).fill('预演配置');
  await add.getByRole('textbox', { name: '存储桶（Bucket）' }).fill('demo');
  const credentials = add.getByRole('region', { name: '访问凭据' });
  await credentials.getByRole('textbox', { name: 'Access Key', exact: true }).fill('demo-access');
  await credentials.getByLabel('Secret Key').locator('input').fill('demo-secret');
  await add.getByRole('button', { name: '保存并验证配置' }).click();
  await expect(flow.getByRole('heading', { name: '验证根秘钥' })).toBeVisible();
  await flow.getByRole('button', { name: '结束验证' }).click();
  await expect(page.getByText(/当前还未添加任何存储源/)).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as Window & { __storagePreviewCalls: string[] }).__storagePreviewCalls,
    ),
  ).toEqual([]);
});

test('sync settings show partial completion separately from a fatal error', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    const issues = {
      count: 1,
      firstCode: 'ATTACHMENT_CONFLICT',
      firstMessage: '发现同路径附件内容冲突，已保留本地文件',
    };
    let attempts = 0;
    let lastSyncAt: string | null = null;
    let lastSyncIssues: typeof issues | null = null;
    let error: string | null = null;
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 1,
        async invoke(command: string, args: { key?: string } = {}) {
          switch (command) {
            case 'plugin:event|listen':
              return 1;
            case 'privacy_password_status':
              return { enabled: false, locked: false };
            case 'setting_get':
              return args.key === 'onboarding.completed' ? true : null;
            case 'plugin_list':
            case 'backup_list':
            case 'sync_conflicts':
              return [];
            case 'sync_status':
              return {
                config: {
                  vaultId: 'preview',
                  endpoint: 'http://127.0.0.1:9000',
                  region: 'us-east-1',
                  bucket: 'preview',
                  prefix: 'test',
                  pathStyle: true,
                  storageSourceEnabled: true,
                  storageSourceVerification: { state: 'healthy' },
                  enabled: false,
                  syncIntervalMinutes: 5,
                  localBackupEnabled: false,
                  localBackupIntervalHours: 24,
                  cloudBackupEnabled: false,
                  cloudBackupIntervalHours: 24,
                },
                configured: true,
                pendingChanges: 0,
                conflicts: 0,
                lastSyncAt,
                lastSyncIssues,
                lastBackupAt: null,
                lastCloudBackupAt: null,
                error,
              };
            case 'sync_now':
              attempts += 1;
              if (attempts === 2) {
                error = '无法连接对象存储';
                throw { code: 'S3_REQUEST_FAILED', message: error };
              }
              error = null;
              lastSyncAt = `2026-11-24T09:0${attempts}:00+08:00`;
              lastSyncIssues = attempts === 1 ? issues : null;
              return { issues: lastSyncIssues };
            default:
              return null;
          }
        },
      },
    });
  });
  await page.goto('/settings?section=sync');
  const status = page.getByRole('region', { name: '同步状态', exact: true });
  const sync = status.getByRole('button', { name: '立即同步' });
  const time = status.locator('#setting-sync-now p');
  await sync.click();
  await expect(
    page.locator('[data-slot="toast"]:not([data-exiting])').getByText('同步部分完成，1 项未完成'),
  ).toBeVisible();
  await expect(time).toContainText('2026-11-24T09:01:00+08:00 · 1 项未完成');
  await expect(time).toContainText('已保留本地文件');
  await expect(status.locator('.error-panel')).toHaveCount(0);
  await status.screenshot({
    path: testInfo.outputPath('partial-sync.png'),
    animations: 'disabled',
  });

  await sync.click();
  await expect(status.locator('.error-panel')).toHaveText('无法连接对象存储');
  await expect(time).toContainText('2026-11-24T09:01:00+08:00');

  await sync.click();
  await expect(time).toHaveText('2026-11-24T09:03:00+08:00');
  await expect(status.locator('.error-panel')).toHaveCount(0);
});

test('settings rows and groups use compact vertical spacing', async ({ page }) => {
  await page.goto('/settings?section=general');
  const groups = page.locator('.setting-group');
  await expect(groups).toHaveCount(4);
  const boxes = await groups.evaluateAll((elements) =>
    elements.map((element) => {
      const title = element.querySelector('.setting-group-heading')!.getBoundingClientRect();
      const panel = element.querySelector('.setting-group-panel')!.getBoundingClientRect();
      return {
        headingTop: title.top,
        headingBottom: title.bottom,
        panelTop: panel.top,
        panelBottom: panel.bottom,
      };
    }),
  );
  const headingGap = boxes[0]!.panelTop - boxes[0]!.headingBottom;
  const groupGap = boxes[1]!.headingTop - boxes[0]!.panelBottom;
  expect(headingGap).toBeGreaterThanOrEqual(6);
  expect(headingGap).toBeLessThanOrEqual(10);
  expect(groupGap).toBeGreaterThan(headingGap);
  expect(groupGap).toBeLessThanOrEqual(20);
  expect((await groups.first().locator('.setting-row').boundingBox())!.height).toBeLessThan(65);
  await mkdir('test-results/settings-groups', { recursive: true });
  await page.screenshot({ path: 'test-results/settings-groups/general.png' });
});

const sampleInvite = 'islune://sync/clone/v1/' + 'EXAMPLE_ONLY_1234567890'.repeat(27);
async function cloneFixture(page: Page, configured = true, incoming = false) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await syncFixture(page, configured);
  await page.addInitScript(
    ({ sample, incoming }) => {
      const mock = {
        id: 0,
        used: false,
        offline: false,
        incoming,
        copied: '',
        phase: 'waiting',
        count: 0,
        calls: [] as string[],
        data: '',
        fail: false,
        ttl: 600,
      };
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            mock.copied = text;
          },
        },
      });
      Object.assign(window, {
        pairingMock: mock,
        mockPairing: async (
          cmd: string,
          args: {
            jobId: string;
            request: { action: string; link?: string; code?: string; localData?: string };
            progress?: { onmessage: (stage: string) => void };
          },
        ) => {
          if (cmd === 'sync_clone_link') {
            const link = mock.incoming ? sample : null;
            mock.incoming = false;
            return link;
          }
          const { action } = args.request;
          mock.calls.push(cmd + '.' + action);
          const expiresAt = Math.floor(Date.now() / 1000) + mock.ttl;
          if (cmd === 'sync_clone_share') {
            if (action === 'cancel' && mock.offline)
              throw {
                code: 'PAIRING_REVOKE_PENDING',
                message: '本机已停止分享，暂时无法确认远端清理。',
              };
            if (action === 'start')
              return { id: String(++mock.id), link: sample + mock.id, expiresAt };
            if (action === 'approve') {
              if (args.request.code !== '16014855') throw { message: '核对码错误' };
              mock.phase = 'bound';
              return { state: 'delivering' };
            }
            return { state: mock.phase, code: '16014855' };
          }
          if (action === 'connect') {
            if (!args.request.link?.startsWith(sample))
              throw { code: 'PAIRING_INVALID', message: '无效链接' };
            if (mock.used)
              throw {
                code: 'PAIRING_USED',
                message: '此同步链接已授权给一台设备，请在源设备重新生成。',
              };
            return { state: 'waiting', code: '16014855', expiresAt };
          }
          if (action === 'poll') return { state: mock.phase };
          if (action === 'apply') {
            mock.count++;
            args.progress?.onmessage('key');
            if (mock.fail) {
              mock.fail = false;
              throw { code: 'PAIRING_NETWORK', message: '网络异常，请重试' };
            }
            if (!args.request.localData) return { state: 'choose' };
            mock.data = args.request.localData;
            return { state: 'restarting' };
          }
          return null;
        },
      });
    },
    { sample: sampleInvite, incoming },
  );
  await page.goto('/settings?section=sync');
  await expect(page.getByRole('button', { name: '开始克隆' })).toBeVisible();
}

async function expectPreviewOnly(page: Page) {
  expect(
    await page.evaluate(() => ({
      clone: Reflect.get(window, 'pairingMock').calls,
      storage: Reflect.get(window, '__storagePreviewCalls'),
      config: sessionStorage.getItem('sync.config'),
    })),
  ).toEqual({ clone: [], storage: [], config: null });
}

test('sync clone developer preview works without a source or the preview-only preference', async ({
  page,
}, testInfo) => {
  await cloneFixture(page, false);
  await page.goto('/settings?section=about&page=developer');
  const launch = page.getByRole('button', { name: '预演克隆', exact: true });
  await expect(launch).toBeDisabled();
  await page.getByRole('switch', { name: '开发者模式' }).press('Space');
  await expect(launch).toBeEnabled();
  await expect(page.getByRole('switch', { name: '仅预演设置动效' })).not.toBeChecked();
  await launch.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAccessibleName('克隆同步配置（预演）');
  await expect(dialog.getByRole('switch')).toHaveCount(0);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page
    .getByRole('navigation', { name: '设置分类' })
    .getByRole('button', { name: '同步与备份' })
    .click();
  const start = page.getByRole('button', { name: '开始克隆' });
  await start.click();
  const toggle = dialog.getByRole('switch', { name: '预演模式' });
  await expect(toggle).toBeChecked();
  const source = dialog.getByRole('button', { name: /我是源设备/ });
  await expect(source).toBeEnabled();
  await dialog.screenshot({
    path: testInfo.outputPath('preview-roles.png'),
    animations: 'disabled',
  });
  await toggle.press('Space');
  await expect(source).toBeDisabled();
  await expect(dialog.getByRole('button', { name: /我是新设备/ })).toBeEnabled();
  await toggle.press('Space');
  await source.click();
  await expect(dialog).toHaveAccessibleName('分享同步配置（预演）');
  const link = dialog.getByRole('textbox', { name: '同步链接' });
  await expect(link).toHaveValue(/^islune:\/\/sync\/clone\/preview\/1\//);
  await expect(dialog.getByRole('img', { name: '同步配置二维码' })).toBeVisible();
  await expect(dialog.locator('.dialog-body').getByRole('timer')).toBeVisible();
  await dialog.screenshot({
    path: testInfo.outputPath('preview-share.png'),
    animations: 'disabled',
  });
  await dialog.getByRole('button', { name: '重新生成' }).click();
  await expect(link).toHaveValue(/^islune:\/\/sync\/clone\/preview\/2\//);
  await dialog.getByRole('button', { name: '模拟设备连接' }).click();
  await expect(dialog).toContainText('1601 4855');
  await dialog.getByRole('button', { name: '允许连接' }).click();
  await expect(dialog).toContainText('分享预演完成');
  await expect(dialog.getByRole('timer')).toHaveCount(0);
  await dialog.getByRole('button', { name: '完成' }).click();
  await start.click();
  await source.click();
  await dialog.getByRole('button', { name: '取消分享' }).click();
  await expect(dialog).toHaveCount(0);
  await expectPreviewOnly(page);
});

test('sync clone rehearses authorization, migration and first sync entirely with preset data', async ({
  page,
}, testInfo) => {
  await cloneFixture(page, false);
  await page.evaluate(() => sessionStorage.setItem('ui.developerMode', 'true'));
  await page.reload();
  await page.getByRole('button', { name: '开始克隆' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /我是新设备/ }).click();
  await expect(dialog).toHaveAccessibleName('快速配置同步（预演）');
  const link = dialog.getByRole('textbox', { name: '同步链接' });
  await expect(link).toHaveValue(/^islune:\/\/sync\/clone\/preview\//);
  await expect(link).not.toBeEditable();
  await expect(dialog.locator('input[type=file],video')).toHaveCount(0);
  await dialog.getByRole('button', { name: '连接源设备' }).click();
  await expect(dialog.locator('.dialog-body').getByRole('timer')).toBeVisible();
  await expect(dialog).toContainText('1601 4855');
  await dialog.screenshot({
    path: testInfo.outputPath('preview-wait.png'),
    animations: 'disabled',
  });
  await dialog.getByRole('button', { name: '模拟授权' }).click();
  await expect(dialog.getByRole('progressbar')).toBeVisible();
  await dialog.getByRole('button', { name: '舍弃本地数据' }).click();
  await expect(dialog.getByRole('button', { name: '确认舍弃' })).toBeVisible();
  await dialog.getByRole('button', { name: '返回' }).click();
  await dialog.getByRole('button', { name: '合并并同步' }).click();
  await expect(dialog.getByText('模拟重启并准备首次同步')).toBeVisible();
  await expect(dialog.locator('[role=progressbar][aria-valuenow]')).toBeVisible();
  await expect(dialog.getByRole('heading', { name: '首次同步完成' })).toBeVisible();
  await dialog.getByRole('button', { name: '完成' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('switch', { name: '自动同步', exact: true })).not.toBeChecked();
  await expectPreviewOnly(page);
});

test('sync clone keeps configured developer sessions live unless preview is selected', async ({
  page,
}) => {
  await cloneFixture(page);
  await page.evaluate(() => sessionStorage.setItem('ui.developerMode', 'true'));
  await page.reload();
  const start = page.getByRole('button', { name: '开始克隆' });
  const dialog = page.getByRole('dialog');
  await start.click();
  await expect(dialog.getByRole('switch', { name: '预演模式' })).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: /我是源设备/ })).toBeEnabled();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.evaluate(() => sessionStorage.setItem('ui.developer.previewTransitions', 'true'));
  await page.reload();
  await start.click();
  await expect(dialog).toHaveAccessibleName('克隆同步配置（预演）');
  await expect(dialog.getByRole('switch')).toHaveCount(0);
  await dialog.getByRole('button', { name: /我是源设备/ }).click();
  await expect(dialog.getByRole('button', { name: '模拟设备连接' })).toBeVisible();
  await dialog.getByRole('button', { name: '取消分享' }).click();
  await expectPreviewOnly(page);
});

test('sync clone settings and roles, encrypted link, QR and one approval', async ({
  page,
}, testInfo) => {
  await cloneFixture(page);
  const group = page.getByRole('region', { name: '同步设置', exact: true });
  await expect(group.locator('.setting-row > div:first-child > strong')).toHaveText([
    '自动同步',
    '同步间隔（分钟）',
    '克隆同步配置',
  ]);
  await group.screenshot({
    path: testInfo.outputPath('clone-settings.png'),
    animations: 'disabled',
  });
  await group.getByRole('button', { name: '开始克隆' }).click();
  const dialog = page.getByRole('dialog');
  const source = dialog.getByRole('button', { name: /我是源设备/ });
  const target = dialog.getByRole('button', { name: /我是新设备/ });
  await expect(source).toBeEnabled();
  expect((await target.boundingBox())!.x).toBeGreaterThan((await source.boundingBox())!.x);
  await dialog.screenshot({ path: testInfo.outputPath('roles.png'), animations: 'disabled' });
  await source.click();
  await expect(dialog.getByRole('timer')).toHaveAccessibleName(/剩余时间 (10:00|09:5[0-9])/);
  const invite = dialog.getByRole('textbox', { name: '同步链接' });
  await expect(invite).toHaveValue(sampleInvite + '1');
  const qr = dialog.getByRole('img', { name: '同步配置二维码' });
  await expect(qr).toBeVisible();
  await dialog.screenshot({ path: testInfo.outputPath('source.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '复制链接' }).click();
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'pairingMock').copied))
    .toBe(sampleInvite + '1');
  await dialog.getByRole('button', { name: '重新生成' }).click();
  await expect(invite).toHaveValue(sampleInvite + '2');
  await page.evaluate(() => {
    Reflect.get(window, 'pairingMock').phase = 'approval';
  });
  await expect(dialog).toContainText('1601 4855');
  await dialog.screenshot({ path: testInfo.outputPath('approve.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '允许连接' }).click();
  await expect(dialog).toContainText('设备已绑定');
  await expect(invite).toHaveCount(0);
  await expect(dialog.getByRole('timer')).toHaveCount(0);
  await dialog.getByRole('button', { name: '完成' }).click();
  await expect(dialog).toHaveCount(0);
});

test('sync clone centers the countdown and rolls only changed digits across minute boundaries', async ({
  page,
}, testInfo) => {
  await cloneFixture(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const start = new Date(2026, 11, 29, 12).getTime();
  await page.clock.setFixedTime(start);
  await page.evaluate(() => {
    Reflect.get(window, 'pairingMock').ttl = 62;
  });
  await page.getByRole('button', { name: '开始克隆' }).click();
  await page.getByRole('button', { name: /我是源设备/ }).click();
  const dialog = page.getByRole('dialog');
  const timer = dialog.getByRole('timer');
  const spinner = dialog.getByText('等待设备连接', { exact: true }).locator('svg');
  await expect(spinner).toHaveCSS('animation-duration', '1s');
  await expect(spinner).toHaveCSS('animation-timing-function', 'linear');
  await expect(dialog.locator('.dialog-header').getByRole('timer')).toHaveCount(0);
  await expect(dialog.locator('.dialog-body').getByRole('timer')).toBeVisible();
  const value = timer.locator('.clone-time-value');
  const changed = value.locator('.rolling-digit[data-previous]');
  await expect(timer).toHaveAccessibleName('剩余时间 01:02');
  await expect(changed).toHaveCount(0);
  const width = await value.evaluate((el) => el.offsetWidth);
  const checkPosition = async () => {
    // The dialog changes height as the QR loads. Compare positions in a single frame.
    const layout = await dialog.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const digits = el.querySelector('.clone-time-value')!;
      const time = digits.getBoundingClientRect();
      const header = el.querySelector('.dialog-header')!.getBoundingClientRect();
      const input = el.querySelector('.clone-link')!.getBoundingClientRect();
      return {
        belowHeader: el.querySelector('.clone-time')!.getBoundingClientRect().top - header.bottom,
        offset: Math.abs(time.x + time.width / 2 - (box.x + box.width / 2)),
        gap: input.top - time.bottom,
        font: parseFloat(getComputedStyle(digits).fontSize),
      };
    });
    expect(layout.offset).toBeLessThan(1);
    expect(layout.belowHeader).toBeGreaterThanOrEqual(0);
    expect(layout.gap).toBeGreaterThan(0);
    expect(layout.font).toBeGreaterThanOrEqual(36);
  };
  await checkPosition();
  await page.clock.setFixedTime(start + 1000);
  await expect(value).toHaveText('01:01');
  await expect(changed).toHaveCount(1);
  await expect(changed).toHaveAttribute('data-previous', '2');
  await expect(changed).toHaveCSS('animation-name', 'roll-digit');
  await page.clock.setFixedTime(start + 2000);
  await expect(value).toHaveText('01:00');
  await expect(timer).toHaveAttribute('data-urgent', 'true');
  await page.clock.setFixedTime(start + 3000);
  await expect(value).toHaveText('00:59');
  await expect(changed).toHaveText(['0', '5', '9']);
  expect(await value.evaluate((el) => el.offsetWidth)).toBe(width);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(spinner).toHaveCSS('animation-name', 'none');
  await page.clock.setFixedTime(start + 4000);
  await expect(value).toHaveText('00:58');
  await expect(changed.last()).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(spinner).toHaveCSS('animation-name', 'spin');
  await expect(spinner).toHaveCSS('animation-duration', '1s');
  await expect(changed).toHaveCount(0);
  await page.clock.setFixedTime(start + 5000);
  await expect(value).toHaveText('00:57');
  await expect(changed).toHaveCount(1);
  await expect(changed).toHaveCSS('animation-name', 'roll-digit');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const viewport of [
    { width: 780, height: 600 },
    { width: 420, height: 660 },
  ]) {
    await page.setViewportSize(viewport);
    await checkPosition();
    await expect(dialog.getByRole('img', { name: '同步配置二维码' })).toBeInViewport({ ratio: 1 });
  }
  await dialog.screenshot({
    path: testInfo.outputPath('countdown-small.png'),
    animations: 'disabled',
  });
});

test('sync clone reads its own QR image, retries and protects existing data', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 780, height: 600 });
  await cloneFixture(page);
  const start = page.getByRole('button', { name: '开始克隆' });
  const dialog = page.getByRole('dialog');
  await start.click();
  await dialog.getByRole('button', { name: /我是源设备/ }).click();
  const qr = await dialog.getByRole('img', { name: '同步配置二维码' }).screenshot();
  await dialog.getByRole('button', { name: '取消分享' }).click();
  await expect(dialog).toHaveCount(0);
  await start.click();
  await dialog.getByRole('button', { name: /我是新设备/ }).click();
  await dialog.screenshot({ path: testInfo.outputPath('join.png'), animations: 'disabled' });
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'mock.png', mimeType: 'image/png', buffer: qr });
  await expect(dialog.getByRole('textbox', { name: '同步链接' })).toHaveValue(sampleInvite + '1');
  await dialog.getByRole('button', { name: '连接源设备' }).click();
  await expect(dialog).toContainText('等待源设备授权');
  await expect(dialog.getByRole('timer')).toHaveAccessibleName(/剩余时间 (10:00|09:5[0-9])/);
  await dialog.screenshot({ path: testInfo.outputPath('waiting.png'), animations: 'disabled' });
  await page.evaluate(() => {
    Object.assign(Reflect.get(window, 'pairingMock'), { phase: 'authorized', fail: true });
  });
  await expect(dialog.getByRole('alert')).toContainText('网络异常');
  await dialog.getByRole('button', { name: '重试' }).click();
  await expect(dialog).toContainText('原数据库会保留 7 天');
  await dialog.screenshot({ path: testInfo.outputPath('choose.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '舍弃本地数据' }).click();
  await expect(dialog.getByRole('button', { name: '确认舍弃' })).toBeVisible();
  await dialog.getByRole('button', { name: '返回' }).click();
  await dialog.getByRole('button', { name: '合并并同步' }).click();
  await expect(dialog).toContainText('正在重启');
  const result = await page.evaluate(() => Reflect.get(window, 'pairingMock'));
  expect(result.data).toBe('merge');
  expect(result.calls.filter((value: string) => value.endsWith('.connect'))).toHaveLength(1);
  expect(result.calls).toContain('sync_clone_share.cancel');
});

test('sync clone opens a deep link without sending until confirmed and blocks an unverified source', async ({
  page,
}) => {
  await cloneFixture(page, false, true);
  const dialog = page.getByRole('dialog', { name: '快速配置同步' });
  await expect(dialog.getByRole('textbox')).toHaveValue(sampleInvite);
  expect(await page.evaluate(() => Reflect.get(window, 'pairingMock').calls)).toEqual([]);
  await page.evaluate(() => {
    Reflect.get(window, 'pairingMock').used = true;
  });
  await dialog.getByRole('button', { name: '连接源设备' }).click();
  await expect(dialog).toContainText('已授权给一台设备');
  await dialog.getByRole('button', { name: '使用新链接' }).click();
  await expect(dialog.getByRole('textbox')).toHaveValue('');
  await dialog.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '开始克隆' }).click();
  await expect(page.getByRole('button', { name: /我是源设备/ })).toBeDisabled();
  await page.getByRole('button', { name: /我是新设备/ }).click();
  await dialog.getByRole('textbox').fill('https://example.org');
  await dialog.getByRole('button', { name: '连接源设备' }).click();
  await expect(dialog).toContainText('请粘贴完整');
});

test('sync clone expiration hides the QR and supports a fresh invitation', async ({ page }) => {
  await cloneFixture(page);
  await page.evaluate(() => {
    Reflect.get(window, 'pairingMock').ttl = 2;
  });
  await page.getByRole('button', { name: '开始克隆' }).click();
  await page.getByRole('button', { name: /我是源设备/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('img', { name: '同步配置二维码' })).toBeVisible();
  await expect(dialog).toContainText('同步链接已过期');
  await expect(dialog.getByRole('timer')).toHaveAccessibleName('剩余时间 00:00');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await page.evaluate(() => {
    Reflect.get(window, 'pairingMock').ttl = 600;
  });
  await dialog.getByRole('button', { name: '重新生成' }).click();
  await expect(dialog.getByRole('textbox')).toHaveValue(sampleInvite + '2');
});

test('sync clone stops sharing offline without trapping the user', async ({ page }) => {
  await cloneFixture(page);
  await page.getByRole('button', { name: '开始克隆' }).click();
  await page.getByRole('button', { name: /我是源设备/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('img', { name: '同步配置二维码' })).toBeVisible();
  await page.evaluate(() => {
    Reflect.get(window, 'pairingMock').offline = true;
  });
  await dialog.getByRole('button', { name: '取消分享' }).click();
  await expect(dialog.getByRole('alert')).toContainText('本机已停止分享');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('sync clone scans video locally, stops the camera, and offers a fallback without permission', async ({
  page,
}) => {
  await cloneFixture(page);
  const start = page.getByRole('button', { name: '开始克隆' });
  await start.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /我是源设备/ }).click();
  const png = await dialog.getByRole('img', { name: '同步配置二维码' }).screenshot();
  await dialog.getByRole('button', { name: '取消分享' }).click();
  await expect(dialog).toHaveCount(0);
  await start.click();
  await dialog.getByRole('button', { name: /我是新设备/ }).click();
  await page.evaluate(async (data) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 576;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    let denied = true;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: async (options: MediaStreamConstraints) => {
          if (denied || options.audio !== false) {
            denied = false;
            throw new DOMException('Denied', 'NotAllowedError');
          }
          const stream = canvas.captureStream(10);
          const track = stream.getVideoTracks()[0];
          Object.assign(window, { cameraTrack: track });
          const timer = window.setInterval(() => {
            if (track.readyState === 'ended') return window.clearInterval(timer);
            ctx.drawImage(image, 0, 0, 576, 576);
          }, 90);
          return stream;
        },
      },
    });
  }, png.toString('base64'));
  const scan = dialog.getByRole('button', { name: '扫描二维码' });
  await scan.click();
  await expect(dialog.getByRole('alert')).toContainText('检查相机权限');
  await expect(dialog.getByRole('button', { name: '选择二维码图片' })).toBeEnabled();
  await scan.click();
  await expect(dialog.getByRole('textbox')).toHaveValue(sampleInvite + '1');
  await expect(dialog.locator('video')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'cameraTrack').readyState))
    .toBe('ended');
  expect(await page.evaluate(() => Reflect.get(window, 'pairingMock').calls)).not.toContain(
    'sync_clone_receive.connect',
  );
});
