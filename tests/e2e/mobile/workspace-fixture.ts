import type { Page } from '@playwright/test';
import type { StorageReport } from '../../../apps/desktop/src/pages/settings/StorageAnalysis';
import { appVersion } from '../fixtures/about';

export async function start(
  page: Page,
  mode:
    | 'new'
    | 'resume'
    | 'existing'
    | 'links'
    | 'tools'
    | 'widget'
    | 'particles'
    | 'locked'
    | 'reduced'
    | 'notices'
    | 'catalog-error'
    | 'cold'
    | 'updates'
    | 'no-home'
    | 'start-in-settings'
    | 'options'
    | 'cache'
    | 'cache-off'
    | 'install'
    | 'reinstall'
    | 'setup-install'
    | 'many-notices'
    | 'late-bars' = 'existing',
) {
  const options = { mode, versionName: appVersion };
  await page.addInitScript(({ mode, versionName }) => {
    let fresh = mode === 'new';
    let notifications = false;
    let alarm = false;
    const values: Record<string, unknown> =
      mode === 'resume' || mode === 'setup-install'
        ? { 'onboarding.completed': false, 'onboarding.step': 'plugins' }
        : {};
    if (mode === 'no-home' || mode === 'start-in-settings')
      values['ui.mobilePreferences'] = { removeHome: true };
    if (mode === 'cache-off') values['ui.mobilePreferences'] = { retainPluginPages: false };
    if (mode === 'start-in-settings') {
      values['ui.mobileNavigation'] = 'org.example.test/reader';
      values['ui.mobileStartup'] = 'settings';
    }
    if (mode === 'particles' || mode === 'reduced') {
      values['ui.mobilePreferences'] = {
        startupAnimation: 'particles',
        reduceMotion: mode === 'reduced',
      };
    }
    let notices =
      mode === 'notices'
        ? [
            {
              id: 'sample',
              title: '阅读提醒',
              body: '打开稍后阅读列表',
              source: 'local',
              createdAt: new Date().toISOString(),
              read: true,
            },
            {
              id: 'keep',
              title: '同步完成',
              body: '已保存变更',
              source: 'local',
              createdAt: new Date().toISOString(),
              read: true,
            },
          ]
        : [];
    if (mode === 'updates') values['ui.mobileUpdates'] = { includeBeta: true, onStart: true };
    if (mode === 'many-notices') {
      notices = Array.from({ length: 18 }, (_, i) => ({
        id: 'notice-' + i,
        title: '消息' + (i + 1),
        body: '这是一条供窄屏阅读的提醒。' + (i === 0 ? 'a'.repeat(52) : ''),
        source: 'local',
        createdAt: new Date(Date.now() - i * 60000).toISOString(),
        read: i % 2 === 1,
        ...(i === 0 ? { action: 'sync' } : {}),
      }));
    }
    const cached = {
      id: 'org.example.offline',
      name: '离线读物',
      author: 'Android Lab',
      version: '1.2.3',
      managed: false,
      enabled: true,
      permissions: ['storage.own'],
      grantedPermissions: ['storage.own'],
      entrypoints: { ui: 'ui/index.html' },
    };
    let uninstalled = false;
    const routes: Record<string, unknown>[] = [];
    const callbacks: ((event: unknown) => void)[] = [];
    const listeners = new Map<number, string>();
    const emit = (event: string, payload: unknown) => {
      for (const [id, name] of listeners) {
        if (name === event) callbacks[id]({ event, id, payload });
      }
    };
    window.addEventListener('plugin-updated', () =>
      emit('catalog-plugin-update-status', {
        working: false,
        items: [
          {
            update: {
              id: 'org.example.test',
              name: '阅读',
              currentVersion: '1.0.0',
              version: '1.0.1',
              changes: { added: [], fixed: [], other: [] },
            },
            stage: 'succeeded',
            progress: 100,
          },
        ],
      }),
    );
    window.addEventListener('test-reminder', (event) =>
      emit('mobile-reminder', (event as CustomEvent).detail),
    );
    window.addEventListener('android-back', () => emit('mobile-back', {}));
    window.addEventListener('open-inbox', () => emit('mobile-inbox', {}));
    window.addEventListener('refresh-plugins', () => emit('plugins-changed', {}));
    let oldWebView = false;
    if (mode === 'tools') {
      window.addEventListener('outdated-webview', () => {
        oldWebView = true;
      });
      window.addEventListener('share-text', (event) =>
        emit('mobile-share', { text: (event as CustomEvent).detail, tooLarge: false }),
      );
    }
    if (mode === 'links') {
      window.addEventListener('follow', (event) => {
        emit('mobile-surface', {
          session: routes.at(-1)?.session,
          message: { type: 'islune-plugin-route', route: (event as CustomEvent).detail },
        });
      });
    }
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: (fn: (event: unknown) => void) => callbacks.push(fn) - 1,
        async invoke(command: string, args: Record<string, unknown> = {}) {
          const root = document.documentElement;
          if (root.dataset.holdCommand === command) {
            await new Promise((resolve) =>
              window.addEventListener('release-command', resolve, { once: true }),
            );
          }
          switch (command) {
            case 'catalog_plugin_update_restart':
              root.dataset.restart = String(Number(root.dataset.restart ?? 0) + 1);
              return null;
            case 'mobile_app_info':
              return { versionName, separateInstall: mode !== 'updates' };
            case 'mobile_update_check':
              root.dataset.updateChecks = String(Number(root.dataset.updateChecks ?? 0) + 1);
              root.dataset.updateChannel = args.includeBeta ? 'beta' : 'stable';
              if (!args.includeBeta) return null;
              return {
                id: 'verified-offer',
                version: '1.1.0-beta.1',
                name: 'Islune-v1.1.0-beta.1-android-arm64-setup.apk',
                size: 96468992,
                beta: true,
                releaseDate: '2026-12-31',
                changes: { 'zh-CN': { added: ['笔记图片导出'], fixed: ['深色显示'], other: [] } },
              };
            case 'mobile_update_download': {
              if (args.id !== 'verified-offer' || args.url || args.path)
                throw Error('unexpected offer');
              const channel = args.progress as { id: number };
              callbacks[channel.id]({ index: 0, message: 42 });
              const attempt = Number(root.dataset.downloads ?? 0) + 1;
              root.dataset.downloads = String(attempt);
              if (attempt === 1) {
                root.dataset.downloading = String(args.request);
                await new Promise((done) =>
                  window.addEventListener('cancel-update', done, { once: true }),
                );
                return false;
              }
              if (attempt === 2) throw { code: 'MOBILE_UPDATE', message: '软件更新签名校验失败' };
              return true;
            }
            case 'mobile_update_cancel':
              if (root.dataset.downloading !== args.request) throw Error('wrong request');
              window.dispatchEvent(new Event('cancel-update'));
              return null;
            case 'mobile_update_export':
              if (args.id !== 'verified-offer' || args.url || args.path)
                throw Error('unexpected export');
              root.dataset.exports = String(Number(root.dataset.exports ?? 0) + 1);
              if (root.dataset.exports === '2')
                throw { code: 'MOBILE_UPDATE_CACHE', message: '安装包已失效，请重新下载' };
              return root.dataset.exports !== '1';
            case 'mobile_system_bars':
              if (typeof args.dark !== 'boolean') {
                if (mode === 'late-bars') {
                  await new Promise((done) =>
                    window.addEventListener('release-bars', done, { once: true }),
                  );
                  root.dataset.delayedBars = 'answered';
                }
                return { dark: mode === 'cold' || mode === 'late-bars' };
              }
              root.dataset.systemBars = args.dark ? 'dark' : 'light';
              root.dataset.followSystem = String(args.followSystem);
              return { dark: args.dark };
            case 'mobile_vault_open':
              if (mode === 'cold') {
                await new Promise((done) =>
                  window.addEventListener('release-vault', done, { once: true }),
                );
              }
              if (fresh && args.action === 'retry')
                throw { code: 'VAULT_NEW', message: '新数据库' };
              if (args.action === 'initialize') {
                if (!fresh) throw Error('Repeated vault creation');
                fresh = false;
                values['onboarding.completed'] = false;
                values['onboarding.step'] = args.addSource ? 'add' : 'plugins';
                values['ui.mobilePreferences'] = args.firstRun;
                root.dataset.firstRun = JSON.stringify(args.firstRun);
              }
              return true;
            case 'setting_set':
              if (args.key === 'ui.mobileUpdates')
                localStorage.setItem(args.key, JSON.stringify(args.value));
              values[String(args.key)] = args.value;
              root.dataset.preferences = JSON.stringify(values);
              return null;
            case 'setting_get':
              if (args.key === 'ui.mobileUpdates' && localStorage.getItem(args.key)) {
                return JSON.parse(localStorage.getItem(args.key)!);
              }
              if (mode === 'start-in-settings' && args.key === 'ui.mobileStartup') {
                root.dataset.landingPending = 'true';
                await new Promise((done) =>
                  window.addEventListener('release-landing', done, { once: true }),
                );
              }
              return values[String(args.key)] ?? null;
            case 'privacy_password_status':
              return mode === 'locked'
                ? { enabled: true, locked: true, retrySeconds: 0 }
                : { enabled: false, locked: false };
            case 'privacy_status':
              return { captureProtected: false, captureSupported: true };
            case 'developer_avatar':
              // The cached image must remain visible even if a refresh has no result.
              if (args.refresh) {
                root.dataset.avatarRefresh = 'true';
                return null;
              }
              return 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
            case 'external_open':
              root.dataset.externalUrl = String(args.url);
              return null;
            case 'mobile_application_settings':
              root.dataset.appSettings = String(Number(root.dataset.appSettings ?? 0) + 1);
              return true;
            case 'mobile_finish':
              root.dataset.finished = 'true';
              return null;
            case 'dashboard_load':
              root.dataset.dashboardLoads = String(Number(root.dataset.dashboardLoads ?? 0) + 1);
              if (mode === 'particles') {
                await new Promise((done) =>
                  window.addEventListener('release-dashboard', done, { once: true }),
                );
              }
              return JSON.parse(localStorage.getItem('layout') ?? '{}');
            case 'dashboard_save':
              localStorage.setItem('layout', JSON.stringify(args.layouts));
              return null;
            case 'attachment_cleanup': {
              const dryRun = !!args.dryRun;
              root.dataset.cleanup = (root.dataset.cleanup ?? '') + (dryRun ? 'scan ' : 'clean ');
              return {
                dryRun,
                gracePeriodDays: 7,
                scannedFiles: 12,
                protectedFiles: 7,
                recentFiles: 2,
                unsafeEntries: 0,
                candidateFiles: 3,
                candidateBytes: 2048,
                deletedFiles: dryRun ? 0 : 3,
                deletedBytes: dryRun ? 0 : 2048,
                retainedSnapshots: 4,
                warnings: [],
              };
            }
            case 'plugin_catalog_browse':
              root.dataset.catalogLoads = String(Number(root.dataset.catalogLoads ?? 0) + 1);
              return [
                {
                  ...cached,
                  id: 'org.example.market',
                  name: '手机记事',
                  sha256: 'ab'.repeat(32),
                },
              ];
            case 'plugin_catalog_inspect':
              return {
                manifest: {
                  ...cached,
                  id: args.id,
                  name: '手机记事',
                  permissions: ['storage.own', 'notifications.send'],
                },
                managed: true,
                files: 5,
                expandedBytes: 1048576,
                signature: 'verified:demo',
                warnings: [],
                sha256: args.sha256,
              };
            case 'plugin_catalog_install':
              root.dataset.catalogGrants = JSON.stringify(args.permissions);
              emit('plugins-changed', null);
              return true;
            case 'plugin_inspect': {
              const id = 'staged-' + (Number(root.dataset.inspections ?? 0) + 1);
              root.dataset.inspections = id.split('-')[1];
              return {
                id,
                inspection: {
                  previousPermissions: mode === 'reinstall' ? [] : undefined,
                  manifest: {
                    ...cached,
                    version: '1.3.0',
                    description: '离线阅读和通知',
                    permissions: ['storage.own', 'notifications.send'],
                  },
                  managed: mode === 'install' || mode === 'reinstall',
                  files: 5,
                  expandedBytes: 1048576,
                  signature:
                    mode === 'install' || mode === 'reinstall' ? 'verified:demo' : 'unsigned',
                  warnings: mode === 'install' || mode === 'reinstall' ? [] : ['未签名的本地包'],
                  sha256: 'ab'.repeat(32),
                },
              };
            }
            case 'plugin_cancel_install':
              root.dataset.cancelled = String(args.id);
              return null;
            case 'plugin_install':
              if (!args.password)
                throw { code: 'PRIVACY_PASSWORD_REQUIRED', message: '请验证隐私密码' };
              root.dataset.install = JSON.stringify({
                id: args.id,
                permissions: args.permissions,
                allowUnsigned: args.allowUnsigned,
              });
              return cached;
            case 'plugin_cached_list':
              return [
                { ...cached, id: 'org.example.hidden', name: '桌面缓存', platforms: ['desktop'] },
                ...(uninstalled ? [cached] : []),
              ];
            case 'plugin_uninstall':
              if (args.id !== cached.id) throw Error('Wrong plugin');
              uninstalled = true;
              root.dataset.uninstall = JSON.stringify(args);
              emit('plugins-changed', null);
              return null;
            case 'plugin_catalog_restore':
              if (args.id !== cached.id || !uninstalled) throw Error('Not cached');
              if (!args.password)
                throw { code: 'PRIVACY_PASSWORD_REQUIRED', message: '请验证隐私密码' };
              if (args.password !== '123456')
                throw { code: 'PRIVACY_PASSWORD_INCORRECT', message: '隐私密码错误' };
              uninstalled = false;
              root.dataset.restored = cached.id;
              emit('plugins-changed', null);
              return null;
            case 'plugin_settings_get':
              return values['plugin.options'] ?? { title: '每日阅读' };
            case 'plugin_settings_save':
              values['plugin.options'] = args.changes;
              root.dataset.pluginOptions = JSON.stringify(args);
              return args.changes;
            case 'plugin_list':
              if (mode === 'options')
                return [
                  {
                    ...cached,
                    entrypoints: { wasm: 'engine.wasm' },
                    settings: {
                      groups: [
                        {
                          id: 'reading',
                          title: '阅读偏好',
                          options: [
                            { key: 'title', type: 'text', label: '默认分组名称', default: '' },
                          ],
                        },
                      ],
                    },
                    contributes: {
                      settings: [
                        {
                          id: 'reading-settings',
                          name: '阅读统计',
                          entrypoint: 'render_settings',
                        },
                      ],
                    },
                  },
                ];
              if (mode === 'cache') {
                return [
                  ...(uninstalled ? [] : [cached]),
                  ...['甲', '乙', '丙'].map((name, index) => ({
                    ...cached,
                    author: 'Other',
                    name,
                    id: 'org.example.other' + index,
                  })),
                ];
              }
              return [
                {
                  id: 'org.example.desktop',
                  platforms: ['desktop'],
                  name: '桌面专用',
                  enabled: true,
                  entrypoints: { ui: 'ui/index.html' },
                },
                {
                  id: 'org.example.test',
                  name: '阅读',
                  version: '1.0.0',
                  enabled: true,
                  procedures: mode === 'tools' ? ['recent', 'capture'] : [],
                  grantedPermissions: ['storage.own'],
                  entrypoints: {
                    ui: 'ui/index.html',
                    mobileUi: 'ui/mobile.html',
                    surface: 'embedded',
                  },
                },
                {
                  id: 'org.example.linked',
                  name: '关联笔记',
                  version: '1.2.3',
                  enabled: mode === 'links',
                  entrypoints: { ui: 'ui/index.html', surface: 'embedded' },
                },
              ];
            case 'plugin_contributions':
              root.dataset.inventoryLoaded = 'true';
              return {
                pages: [
                  { pluginId: 'org.example.desktop', name: '桌面专用', id: 'desktop' },
                  { pluginId: 'org.example.linked', name: '关联笔记', id: 'reader' },
                  {
                    pluginId: 'org.example.test',
                    name: '阅读',
                    id: 'reader',
                    mobilePath: 'ui/reader.html',
                  },
                ],
                commands:
                  mode === 'tools'
                    ? [
                        {
                          pluginId: 'org.example.desktop',
                          id: 'other',
                          entrypoint: 'other',
                          name: '桌面命令',
                        },
                        {
                          pluginId: 'org.example.test',
                          id: 'new',
                          entrypoint: 'create',
                          name: '新建阅读记录',
                        },
                      ]
                    : [],
                widgets:
                  mode === 'widget'
                    ? [
                        {
                          pluginId: 'org.example.test',
                          id: 'reading',
                          name: '最近阅读',
                          defaultSize: { w: 4, h: 2 },
                        },
                      ]
                    : [],
              };
            case 'plugin_open':
              if (oldWebView) {
                oldWebView = false;
                throw {
                  code: 'WEBVIEW_UPDATE_REQUIRED',
                  message:
                    '当前系统 WebView 不支持插件页面。请更新 Android System WebView 后重试。',
                };
              }
              routes.push(args);
              root.dataset.routes = JSON.stringify(routes);
              emit('mobile-surface', {
                session: args.session,
                message: { type: 'islune-plugin-ready' },
              });
              return null;
            case 'plugin_position':
              if ((args.bounds as { active?: boolean }).active)
                root.dataset.resumed = String(args.session);
              else root.dataset.parked = String(args.session);
              return null;
            case 'plugin_close':
              root.dataset.closedSession = String(args.session);
              return null;
            case 'mobile_surface_send': {
              const message = args.message as { type: string; id?: string };
              if (message.type === 'islune-plugin-launch') {
                root.dataset.launch = JSON.stringify(message);
                root.dataset.launchCount = String(Number(root.dataset.launchCount ?? 0) + 1);
              }
              if (message.type === 'islune-plugin-theme') {
                root.dataset.pluginTheme = JSON.stringify(message);
                root.dataset.ready = String(routes.length);
              }
              if (message.type === 'islune-mobile-back') {
                emit('mobile-surface', {
                  session: args.session,
                  message: { type: 'islune-mobile-back-result', id: message.id, handled: false },
                });
              }
              return null;
            }
            case 'search_all':
              return {
                results:
                  args.query === '一段'
                    ? [
                        {
                          id: 'a b',
                          title: '一段内容',
                          pluginId: 'org.example.test',
                          pageId: 'reader',
                          payload: { highlight: 3 },
                        },
                        {
                          id: 'filtered',
                          title: '一段隐藏内容',
                          pluginId: 'org.example.desktop',
                          pageId: 'desktop',
                        },
                      ]
                    : [],
                failures: [],
              };
            case 'plugin_procedure':
              if (args.name === 'recent' && args.readOnly === true)
                return [{ id: 'recent', title: '上次阅读' }];
              throw Error('unexpected procedure');
            case 'capture_targets':
              return [
                { id: 'org.example.desktop', name: '桌面专用' },
                { id: 'org.example.test', name: '阅读' },
              ];
            case 'capture_create':
              root.dataset.captured = JSON.stringify(args);
              return { id: 'captured' };
            case 'plugin_invoke':
              if (args.entrypoint === 'render_settings')
                return {
                  type: 'Card',
                  props: { title: '阅读统计' },
                  children: [
                    { type: 'Text', props: { text: '本周已阅读三篇' } },
                    {
                      type: 'Input',
                      id: 'target',
                      props: {
                        inputType: 'number',
                        min: 1,
                        max: 50,
                        label: '每天阅读篇数',
                        value: '3',
                      },
                    },
                  ],
                };
              root.dataset.invoked = JSON.stringify(args);
              return { pageId: 'reader' };
            case 'mobile_notifications':
              notifications ||= args.request === true;
              alarm ||= args.exact === true;
              return { enabled: notifications, exact: alarm };
            case 'notification_settings_get':
              return { preferences: {}, disturb: 'off' };
            case 'onboarding_catalog':
              if (mode === 'setup-install')
                return {
                  remote: [],
                  offers: [{ id: 'official.demo', name: '手机记事', sha256: 'digest' }],
                };
              return { remote: [], offers: [], error: '当前离线' };
            case 'onboarding_inspect_plugin':
              return {
                manifest: {
                  id: args.id,
                  name: '手机记事',
                  permissions: ['storage.own', 'notifications.send'],
                },
              };
            case 'onboarding_install_plugin':
              root.dataset.setupGrants = JSON.stringify(args.permissions);
              return null;
            case 'sync_status':
              return {
                configured: false,
                lastSyncAt: '2026-03-01T08:15:19.678923+08:00',
                pendingChanges: 0,
                conflicts: 0,
                config: { vaultId: 'example', storageSourceEnabled: false },
                keyProtection: { passphraseSet: false },
              };
            case 'data_storage_analysis':
              return {
                totalBytes: 983040000,
                skippedEntries: 0,
                scannedAt: '2026-03-01T08:15:19.678Z',
                categories: [{ id: 'database', bytes: 983040000, fileCount: 1, entries: [] }],
                database: {
                  Ok: {
                    pageSize: 4096,
                    pageCount: 240000,
                    tableBytes: 750000000,
                    indexBytes: 120000000,
                    freeBytes: 110000000,
                    internalBytes: 3040000,
                    plugins: [],
                  },
                },
              } satisfies StorageReport;
            case 'data_info':
              return { databaseSize: 2097152, attachmentCount: 3, attachmentBytes: 5242880 };
            case 'notification_list':
              if (mode === 'catalog-error') {
                if (root.dataset.checkedCatalog) root.dataset.historyChecked = 'true';
                return JSON.parse(localStorage.getItem('catalogNotices') ?? '[]');
              }
              return notices;
            case 'notification_send': {
              if (mode !== 'catalog-error') return null;
              const message = args.message as { title: string; body: string; temporary: boolean };
              if (message.temporary) root.dataset.manualError = message.title;
              else {
                const history = JSON.parse(localStorage.getItem('catalogNotices') ?? '[]');
                history.push({
                  ...message,
                  id: String(history.length),
                  createdAt: new Date().toISOString(),
                  source: 'Islune',
                  read: false,
                });
                localStorage.setItem('catalogNotices', JSON.stringify(history));
              }
              return false;
            }
            case 'notification_read':
              root.dataset.noticeReads = String(Number(root.dataset.noticeReads ?? 0) + 1);
              notices = notices.map((item) =>
                args.id && args.id !== item.id ? item : { ...item, read: true },
              );
              return true;
            case 'notification_delete':
              notices = notices.filter(
                ({ id }) => !((args.ids as string[]) ?? [args.id]).includes(id),
              );
              return true;
            case 'catalog_plugin_updates_check':
              if (mode === 'catalog-error') {
                root.dataset.checkedCatalog = 'true';
                throw Error(localStorage.getItem('catalogFailure') ?? '发布页暂时不可用');
              }
              return [];
            case 'retained_databases':
            case 'backup_list':
            case 'sync_conflicts':
              return [];
            case 'plugin:event|listen':
              listeners.set(Number(args.handler), String(args.event));
              return args.handler;
            case 'plugin:event|unlisten':
              listeners.delete(Number(args.eventId));
              return null;
            default:
              return null;
          }
        },
      },
    });
  }, options);
  await page.goto('/');
}
