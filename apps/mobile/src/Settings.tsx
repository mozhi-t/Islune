import { MobilePluginSettings } from './MobilePluginSettings';
import {
  Badge,
  SettingGroup,
  Toggle,
  Button,
  Dialog,
  DialogFooter,
  Field,
  IconButton,
  Input,
  QueryError,
  SettingRow,
  Switch,
  confirmDialog,
} from '@islune/ui';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  LanguageSettings,
  NavigationSettings,
  PluginPageCacheSetting,
  StartupPageSetting,
} from '../../desktop/src/pages/settings/GeneralControls';
import { ArrowLeft, ChevronRight, Hand } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import {
  BackupActions,
  snapshotLabel,
  type BackupEntry,
} from '../../desktop/src/components/BackupActions';
import {
  call,
  getSetting,
  setSetting,
  type PluginPage,
  type InstalledPlugin,
  type Notify,
  type Preferences,
} from './api';
import { animateTo, motionCurve } from './motion';

import { MobileUpdates, useMobileAppInfo } from './MobileUpdates';
import { GestureSettingsPanel } from './MobileGestures';
import {
  DeveloperEntry,
  DeveloperModeSetting,
  RuntimeSettings,
  StartupPreviewSetting,
} from '../../desktop/src/pages/settings/DeveloperControls';
import {
  settingsSections as sharedSections,
  resolveSettingsSection,
  type SettingsSection as Category,
} from '../../desktop/src/services/settings-sections';
import { useSetDesktopPreferences } from '../../desktop/src/shell/appearance';
import { AboutContent } from '../../desktop/src/pages/settings/AboutSettings';
import {
  BackupTransferRows,
  MaintenanceSettings,
} from '../../desktop/src/pages/settings/DataSettingsSections';
import { AppearanceSettings } from '../../desktop/src/pages/settings/AppearanceSettings';
import { settingCopy } from '../../desktop/src/pages/settings/setting-copy';
import { repository } from '../../desktop/src/pages/settings/about-links';
import { NotificationAccess } from './Startup';
import { SettingsSearch } from './SettingsSearch';
import { NotificationSettings } from '../../desktop/src/pages/settings/NotificationSettings';
import { PrivacyPasswordSettings } from '../../desktop/src/pages/settings/PrivacyPasswordSettings';
import { usePrivacyPasswordStatus } from '../../desktop/src/services/privacy-password';
import { SyncSettings, useSyncStatus } from '../../desktop/src/pages/settings/SyncSettings';
import { RootKeySettings } from '../../desktop/src/pages/settings/RootKeySettings';
import { StorageAnalysis } from '../../desktop/src/pages/settings/StorageAnalysis';
import { RetainedDatabases } from '../../desktop/src/pages/settings/RetainedDatabases';
import { flushAll } from '../../desktop/src/services/autosave';
import type {
  NotificationSettingsSnapshot,
  NotificationPreferences,
} from '../../desktop/src/services/notification-preferences';

export type SettingsSection = Category | 'developer';

// Keep existing links and search anchors stable across desktop and mobile.
const settingsSections = sharedSections.map((section) =>
  section[0] === 'shortcuts' ? (['shortcuts', '快捷手势', Hand] as const) : section,
);
export function mobileSection(destination: string) {
  return destination === 'gestures' ? 'shortcuts' : resolveSettingsSection(destination)?.[0];
}

const categoryFor = (panel: SettingsSection | null) => (panel === 'developer' ? 'about' : panel);
const depth = (panel: SettingsSection | null) => (panel === 'developer' ? 2 : panel ? 1 : 0);
const sectionTitle = (section: SettingsSection) =>
  section === 'developer' ? '开发者选项' : settingsSections.find(([id]) => id === section)![1];

export function parentPanel(section: SettingsSection | null) {
  return section === 'developer' ? 'about' : null;
}

function PanelHeader({ section, back }: { section: SettingsSection; back: () => void }) {
  return (
    <header className="mobile-page-heading settings-heading">
      <IconButton
        variant="ghost"
        aria-label={section === 'developer' ? '返回关于' : '返回设置'}
        onClick={back}
      >
        <ArrowLeft size={20} />
      </IconButton>
      <h1 tabIndex={-1}>{sectionTitle(section)}</h1>
    </header>
  );
}

export function Settings({
  panel,
  anchor,
  entering,
  pages,
  openConfiguration,
  startTour,
  select,
  prefs,
  preferencesReady,
  plugins,
  notify,
  reduced,
}: {
  panel: SettingsSection | null;
  anchor?: string;
  entering: boolean;
  pages: PluginPage[];
  openConfiguration: (plugin: InstalledPlugin) => void;
  startTour: () => void;
  select: (panel: SettingsSection | null, anchor?: string) => void;
  prefs: Preferences;
  preferencesReady: boolean;
  plugins: InstalledPlugin[];
  notify: Notify;
  reduced: boolean;
}) {
  const [transition, setTransition] = useState({ panel, previous: panel });
  const { previous } = transition;
  const moving = panel !== previous && !reduced;
  const retained = categoryFor(panel ?? (moving ? previous : null));
  const developer = panel === 'developer';
  const stage = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const animations = useRef(new Map<HTMLElement, Animation>());
  const changePreferences = useSetDesktopPreferences(true);

  if (transition.panel !== panel) {
    setTransition({ panel, previous: transition.panel });
  }

  useLayoutEffect(() => {
    if (panel === previous) return;
    const strip = track.current!;
    const effects = animations.current;
    let live = true;
    const finish = () => {
      if (!live) return;
      effects.get(strip)?.cancel();
      effects.clear();
      setTransition({ panel, previous: panel });
      if (anchor || document.activeElement !== document.body) return;
      const selector = !panel
        ? '[data-settings-row="' + categoryFor(previous) + '"]'
        : previous === 'developer' && panel === 'about'
          ? '#setting-developer-options button'
          : '.settings-layer:not([inert]) h1';
      strip.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    };
    if (reduced || depth(panel) === depth(previous)) {
      finish();
      return;
    }
    // Move one strip so the two scroll surfaces share an edge, even on a quick reversal.
    const position = (value: SettingsSection | null) => ({
      transform: 'translate3d(' + -100 * depth(value) + '%, 0, 0)',
    });
    const slide = animateTo(strip, effects, position(previous), position(panel), {
      duration: 280,
      easing: motionCurve(strip, '--ease-mobile-slide'),
    });
    void slide.finished.then(finish, () => {});
    return () => {
      live = false;
    };
  }, [panel, previous, reduced, anchor]);

  return (
    <div className="settings-stage" ref={stage} data-moving={moving}>
      <div ref={track} className="settings-track" data-depth={depth(panel)}>
        <div
          className="settings-layer settings-directory"
          hidden={!!panel && !moving}
          inert={!!panel}
        >
          <div className="mobile-page settings-page">
            <SettingsSearch
              category={sectionTitle}
              select={select}
              anchor={anchor}
              moving={moving || entering}
              detail={stage}
            >
              <nav className="settings-index" aria-label="设置分类">
                {settingsSections.map(([key, heading, Icon]) => (
                  <Button
                    key={key}
                    className="settings-link"
                    variant="ghost"
                    data-settings-row={key}
                    onClick={() => select(key)}
                  >
                    <Icon size={18} aria-hidden="true" />
                    <span>{heading}</span>
                    <ChevronRight aria-hidden="true" size={17} />
                  </Button>
                ))}
              </nav>
            </SettingsSearch>
          </div>
        </div>
        {retained && (
          <div
            key={retained}
            className="settings-layer settings-detail"
            inert={!panel || developer}
            hidden={developer && !moving}
          >
            <div className="mobile-page settings-page">
              <PanelHeader section={retained} back={() => select(null)} />
              <section className="settings-panel" aria-label={sectionTitle(retained) + '内容'}>
                {retained === 'general' && (
                  <General
                    pages={pages}
                    prefs={prefs}
                    ready={preferencesReady}
                    change={changePreferences}
                    notify={notify}
                  />
                )}
                {retained === 'appearance' && (
                  <AppearanceSettings
                    value={prefs}
                    ready={preferencesReady}
                    onChange={changePreferences}
                    mobile
                  />
                )}
                {retained === 'home-navigation' && (
                  <HomeNavigation
                    pages={pages}
                    prefs={prefs}
                    ready={preferencesReady}
                    notify={notify}
                  />
                )}
                {retained === 'shortcuts' && (
                  <GestureSettingsPanel
                    notify={notify}
                    hideHome={!!prefs.removeHome}
                    anchor={anchor}
                  />
                )}
                {retained === 'notifications' && <Notifications notify={notify} />}
                {retained === 'data' && (
                  <>
                    <StorageAnalysis />
                    <Data notify={notify} />
                  </>
                )}
                {retained === 'privacy' && <Privacy notify={notify} />}
                {retained === 'sync' && <Sync />}
                {retained === 'plugins' && (
                  <MobilePluginSettings
                    plugins={plugins}
                    notify={notify}
                    openConfiguration={openConfiguration}
                  />
                )}
                {retained === 'update' && <MobileUpdates notify={notify} />}
                {retained === 'about' && (
                  <About notify={notify} openDeveloper={() => select('developer')} />
                )}
              </section>
            </div>
          </div>
        )}
        {(developer || (moving && previous === 'developer')) && (
          <div className="settings-layer settings-detail settings-developer" inert={!developer}>
            <div className="mobile-page settings-page">
              <PanelHeader section="developer" back={() => select('about')} />
              <section className="settings-panel" aria-label="开发者选项内容">
                <DeveloperOptions notify={notify} startTour={startTour} />
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

type DataInfo = { databaseSize: number; attachmentCount: number; attachmentBytes: number };
const size = (bytes: number) =>
  bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

function Data({ notify }: { notify: Notify }) {
  const client = useQueryClient();
  const backups = useQuery({
    queryKey: ['mobile-data', 'backups'],
    queryFn: () => call<BackupEntry[]>('backup_list'),
  });
  const info = useQuery({ queryKey: ['mobile-data'], queryFn: () => call<DataInfo>('data_info') });
  const [busy, setBusy] = useState('');
  const [integrity, setIntegrity] = useState<{ ok: boolean }>();
  const [exportKey, setExportKey] = useState(false);
  const [passphrase, setPassphrase] = useState('');

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    try {
      await action();
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy('');
    }
  }

  return (
    <>
      <SettingGroup id="setting-storage" title="本地存储">
        <QueryError error={info.error} retry={info.refetch} />
        <SettingRow
          title="数据库"
          description={info.data ? size(info.data.databaseSize) : '应用私有存储'}
        />
        <SettingRow
          title="附件"
          description={
            info.data
              ? `${info.data.attachmentCount} 个 · ${size(info.data.attachmentBytes)}`
              : '正在读取…'
          }
        />
      </SettingGroup>
      <RetainedDatabases />
      <MaintenanceSettings
        mobile
        pending={busy}
        setPending={(action) => setBusy(action ?? '')}
        integrity={integrity}
        setIntegrity={setIntegrity}
        refresh={() => void info.refetch()}
      />
      <SettingGroup title="导出与恢复">
        <BackupTransferRows
          mobile
          disabled={!!busy}
          exporting={busy === 'export'}
          restoring={busy === 'restore'}
          onExport={() =>
            void run('export', async () => {
              if (await call<boolean>('backup_export')) notify('加密备份已导出');
            })
          }
          chooseBackup={() =>
            void run('restore', async () => {
              if (!(await call<boolean>('backup_pick'))) return;
              const confirmed = await confirmDialog({
                title: '恢复备份？',
                description: '验证后将用备份替换当前数据，并保留恢复前的安全快照。',
                confirmLabel: '恢复',
              });
              if (confirmed) {
                await call('backup_restore');
                notify('备份已恢复');
              } else await call('backup_cancel');
            })
          }
        />
        <SettingRow
          id="setting-export-key"
          title="恢复密钥"
          description="在另一台设备恢复备份时使用，请与备份分开保管。"
        >
          <Button variant="outline" disabled={!!busy} onClick={() => setExportKey(true)}>
            导出密钥
          </Button>
        </SettingRow>
        <QueryError error={backups.error} retry={backups.refetch} />
        {backups.data?.map((backup) => {
          const time = localTime(backup.createdAt);
          const scope = backup.snapshotKind
            ? `${snapshotLabel(backup.snapshotKind)} · 仅数据库`
            : '本机备份 · 数据库与附件';
          return (
            <SettingRow
              key={backup.id}
              title={time}
              description={`${scope} · ${size(backup.size)}`}
            >
              <div className="mobile-backup-actions">
                <BackupActions
                  backup={backup}
                  disabled={!!busy}
                  restoring={busy === backup.id}
                  onRestore={() =>
                    run(backup.id, async () => {
                      await call('backup_restore', { backupId: backup.id });
                      await backups.refetch();
                      notify('备份已恢复');
                    })
                  }
                  onDeleteSnapshot={() =>
                    run('deleteSnapshot', async () => {
                      await call('backup_delete_snapshot', { backupId: backup.id });
                      await backups.refetch();
                      notify('快照已删除');
                    })
                  }
                />
              </div>
            </SettingRow>
          );
        })}
      </SettingGroup>
      <SettingGroup title="恢复初始设置">
        <SettingRow
          id="setting-reset-user-data"
          title="重置用户数据"
          description="在系统设置中清除本机数据并恢复初始设置。请先备份数据并单独保管恢复密钥"
        >
          <Button
            variant="outline"
            outlineTone="danger"
            disabled={!!busy}
            onClick={() =>
              void run('app-settings', async () => {
                if (
                  !(await confirmDialog({
                    title: '前往系统设置重置数据？',
                    description:
                      '打开应用信息后，在「存储」中选择清除数据并确认，才会永久删除本机数据库、密钥、附件、插件和应用内备份。云端数据会保留。仅打开设置不会删除内容。',
                    confirmLabel: '打开应用信息',
                    variant: 'primary',
                  }))
                )
                  return;
                await flushAll();
                if (!(await call<boolean>('mobile_application_settings')))
                  notify('请从 Android 设置的应用列表打开 Islune 的应用信息。', 'error');
              })
            }
          >
            重置数据
          </Button>
        </SettingRow>
      </SettingGroup>
      <Dialog
        open={exportKey}
        title="导出恢复密钥"
        description="可以为密钥文件设置一个恢复口令。"
        onOpenChange={(open) => {
          if (!open && !busy) {
            setExportKey(false);
            setPassphrase('');
          }
        }}
      >
        <Field label="恢复口令（可选）">
          <Input
            type="password"
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
          />
        </Field>
        <DialogFooter>
          <Button
            disabled={!!busy}
            onClick={() => {
              setExportKey(false);
              setPassphrase('');
            }}
          >
            取消
          </Button>
          <Button
            variant="primary"
            busy={busy === 'key'}
            onClick={() =>
              void run('key', async () => {
                if (await call<boolean>('mobile_export_key', { passphrase })) {
                  setExportKey(false);
                  setPassphrase('');
                  notify('恢复密钥已导出');
                }
              })
            }
          >
            导出
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

function General({
  pages,
  prefs,
  ready,
  change,
  notify,
}: {
  pages: PluginPage[];
  prefs: Preferences;
  ready: boolean;
  change: (values: Partial<Preferences>) => Promise<void>;
  notify: Notify;
}) {
  const hideHome = !!prefs.removeHome;
  const client = useQueryClient();
  const startup = useQuery({
    queryKey: ['ui.mobileStartup'],
    queryFn: () => getSetting<string>('ui.mobileStartup'),
  });
  const save = useMutation({
    mutationFn: ({ key, value }: { key: string; value: string }) => setSetting(key, value),
    onSuccess: (_, input) => client.setQueryData([input.key], input.value),
    onError: (error) => notify(error.message, 'error'),
  });
  return (
    <>
      <LanguageSettings />
      <SettingGroup title="启动与退出">
        <StartupPageSetting
          pages={[
            ...(hideHome ? [] : [{ path: 'home', title: '主页' }]),
            ...pages.map(({ key, title }) => ({ path: key, title })),
            { path: 'settings', title: '设置' },
          ]}
          value={
            startup.data &&
            (pages.some((page) => page.key === startup.data) ||
              startup.data === 'settings' ||
              startup.data === 'last')
              ? startup.data
              : hideHome
                ? 'last'
                : 'home'
          }
          disabled={save.isPending || !startup.isSuccess}
          change={(value) => save.mutate({ key: 'ui.mobileStartup', value })}
        />
      </SettingGroup>
      <SettingGroup title="性能">
        <PluginPageCacheSetting
          checked={!!prefs.retainPluginPages}
          disabled={!ready}
          onChange={(retainPluginPages) => change({ retainPluginPages })}
        />
      </SettingGroup>
    </>
  );
}

function HomeNavigation({
  pages,
  prefs,
  ready,
  notify,
}: {
  pages: PluginPage[];
  prefs: Preferences;
  ready: boolean;
  notify: Notify;
}) {
  const client = useQueryClient();
  const setPreference = useSetDesktopPreferences(true);
  const hidden = Array.isArray(prefs.hiddenNavigation) ? prefs.hiddenNavigation : [];
  const order = useMutation({
    mutationFn: (keys: string[]) => setSetting('ui.mobileOrder', keys),
    onSuccess: (_, keys) => client.setQueryData(['ui.mobileOrder'], keys),
    onError: (error) => notify(error.message, 'error'),
  });
  function move(i: number, step: number) {
    const keys = pages.map((page) => page.key);
    const [moved] = keys.splice(i, 1);
    keys.splice(i + step, 0, moved);
    order.mutate(keys);
  }

  return (
    <>
      <SettingGroup title="主页">
        <SettingRow id="setting-remove-home" {...settingCopy.removeHome}>
          <Toggle
            disabled={!ready}
            checked={!!prefs.removeHome}
            onChange={(removeHome) => setPreference({ removeHome })}
          />
        </SettingRow>
      </SettingGroup>
      <NavigationSettings
        pages={pages.map(({ key, title }) => ({ path: key, title }))}
        hidden={hidden}
        disabled={!ready}
        reordering={order.isPending}
        onVisibilityChange={(hiddenNavigation) => setPreference({ hiddenNavigation })}
        onMove={move}
      />
    </>
  );
}

function localTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString('zh-CN');
}

function Sync() {
  const status = useSyncStatus(true);
  return <SyncSettings status={status} formatTime={localTime} />;
}

function Privacy({ notify }: { notify: Notify }) {
  const sync = useSyncStatus(true);
  const password = usePrivacyPasswordStatus();
  const client = useQueryClient();
  const key = ['native-privacy-status'];
  const status = useQuery({
    queryKey: key,
    queryFn: () => call<{ captureProtected: boolean }>('privacy_status'),
  });
  const protection = useMutation({
    mutationKey: ['home-protection'],
    mutationFn: (enabled: boolean) => call('privacy_set_capture_protection', { enabled }),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
    onError: (error) => notify(error.message, 'error'),
  });
  return (
    <>
      <SettingGroup title="隐私安全">
        <QueryError error={status.error} retry={status.refetch} />
        <SettingRow
          id="setting-capture"
          title="防截屏模式"
          description="阻止截屏和录屏，在最近任务中隐藏页面内容"
        >
          <Switch
            aria-label="防截屏模式"
            checked={!!status.data?.captureProtected}
            disabled={!status.isSuccess || protection.isPending}
            onChange={(e) => protection.mutate(e.target.checked)}
          />
        </SettingRow>
        {password.data?.enabled && (
          <SettingRow title="锁定 Islune" description="再次使用时需要输入隐私密码">
            <Button
              onClick={() =>
                void flushAll()
                  .then(() => call('privacy_password_lock'))
                  .catch((error: Error) => notify(error.message, 'error'))
              }
            >
              立即锁定
            </Button>
          </SettingRow>
        )}
      </SettingGroup>
      <PrivacyPasswordSettings />
      <SettingGroup title="数据安全">
        <SettingRow id="setting-encryption" {...settingCopy.encryption}>
          <Badge color="gray">已启用</Badge>
        </SettingRow>
      </SettingGroup>
      <RootKeySettings status={sync} mobile />
    </>
  );
}

function Notifications({ notify }: { notify: Notify }) {
  const client = useQueryClient();
  const queryKey = ['notification.preferences'];
  const change = useMutation({
    mutationFn: (patch: NotificationPreferences) =>
      call<NotificationSettingsSnapshot>('notification_settings_update', { patch }),
    onMutate: () => client.cancelQueries({ queryKey }),
    onSuccess: async (snapshot) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, snapshot);
    },
  });
  const snapshot = useQuery({
    queryKey,
    queryFn: () => call<NotificationSettingsSnapshot>('notification_settings_get'),
    refetchInterval: change.isPending ? false : 1000,
  });
  return (
    <>
      <QueryError error={snapshot.error} retry={snapshot.refetch} />
      <NotificationSettings
        value={snapshot.data?.preferences}
        disturb={snapshot.data?.disturb ?? 'off'}
        pending={!snapshot.isSuccess}
        saving={change.isPending}
        onChange={async (patch) => {
          try {
            await change.mutateAsync(patch);
            return true;
          } catch (error) {
            notify((error as Error).message, 'error');
            return false;
          }
        }}
        channel={<NotificationAccess details />}
      />
    </>
  );
}

function About({ notify, openDeveloper }: { notify: Notify; openDeveloper: () => void }) {
  const app = useMobileAppInfo();
  const visit = (path: string) =>
    void call('external_open', { url: repository + path }).catch((error: Error) =>
      notify(error.message, 'error'),
    );
  return (
    <>
      <AboutContent version={app.data?.version ?? '…'} mobile />
      <QueryError error={app.error} retry={app.refetch} />
      <DeveloperEntry open={openDeveloper} />
      <SettingGroup title="版本与反馈">
        <SettingRow id="setting-releases" title="发布记录">
          <Button variant="outline" onClick={() => visit('/releases')}>
            查看所有版本
          </Button>
        </SettingRow>
        <SettingRow id="setting-feedback" title="反馈问题">
          <Button variant="outline" onClick={() => visit('/issues')}>
            提交反馈
          </Button>
        </SettingRow>
      </SettingGroup>
    </>
  );
}

function DeveloperOptions({ notify, startTour }: { notify: Notify; startTour: () => void }) {
  const client = useQueryClient();
  const app = useMobileAppInfo();
  const mode = 'ui.developerMode';
  const developer = useQuery({ queryKey: [mode], queryFn: () => getSetting<boolean>(mode) });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => setSetting(mode, enabled),
    onSuccess: (_, enabled) => {
      client.setQueryData([mode], enabled);
      void client.invalidateQueries({ queryKey: ['developer-options'] });
    },
    onError: (error) => notify(error.message, 'error'),
  });
  return (
    <>
      <QueryError error={developer.error} retry={developer.refetch} />
      <DeveloperModeSetting
        mobile
        enabled={developer.data === true}
        disabled={!developer.isSuccess || toggle.isPending}
        onChange={async (enabled) => {
          if (
            !enabled ||
            (await confirmDialog({
              title: '开启开发者模式？',
              description: '仅在测试由官方开发密钥签名的插件时开启。开发版本可能不稳定。',
              confirmLabel: '开启',
            }))
          )
            toggle.mutate(enabled);
        }}
      />
      <SettingGroup title="界面与引导">
        <StartupPreviewSetting mobile />
        <SettingRow
          id="setting-tour"
          title="新手教程"
          description="重新查看主页和应用切换的操作引导"
        >
          <Button variant="outline" onClick={startTour}>
            重新体验
          </Button>
        </SettingRow>
      </SettingGroup>
      <RuntimeSettings
        mobile
        disabled={!app.isSuccess || !developer.data || toggle.isPending}
        environment={() => 'Islune ' + (app.data?.version ?? '…') + ' · Android · Tauri 2'}
      />
    </>
  );
}
