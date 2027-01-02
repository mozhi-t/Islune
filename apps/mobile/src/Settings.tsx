import { PluginIdentity, PluginSearch } from '../../desktop/src/pages/plugins/PluginControls';
import { UninstallPluginDialog } from '../../desktop/src/pages/plugins/UninstallPluginDialog';
import { matchesPlugin } from '../../desktop/src/pages/plugins/plugin-management';
import { permissionNames } from '../../desktop/src/pages/plugins/permissions';
import {
  Badge,
  ButtonGroup,
  SettingGroup,
  Toggle,
  Button,
  Dialog,
  DialogFooter,
  Field,
  IconButton,
  Input,
  QueryError,
  Select,
  SettingRow,
  Switch,
  Table,
  confirmDialog,
} from '@islune/ui';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowUp, ArrowDown, RefreshCw, ChevronRight, Upload, Hand } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PluginManifest } from '@islune/plugin-protocol';
import {
  BackupActions,
  snapshotLabel,
  type BackupEntry,
} from '../../desktop/src/components/BackupActions';
import { PluginDataControls } from '../../desktop/src/plugin-system/PluginData';
import {
  call,
  getSetting,
  hasPluginSettings,
  pluginPrefsKey,
  setSetting,
  supportsMobile,
  type PluginPage,
  type InstalledPlugin,
  type Notify,
  type Preferences,
} from './api';
import { animateTo, motionCurve } from './motion';

import { MobileUpdates, useMobileAppInfo } from './MobileUpdates';
import { GestureSettingsPanel } from './MobileGestures';
import { PLUGIN_SYSTEM } from '@islune/plugin-protocol/system';
import {
  settingsSections as sharedSections,
  resolveSettingsSection,
  type SettingsSection as Category,
} from '../../desktop/src/services/settings-sections';
import { useSetDesktopPreferences } from '../../desktop/src/shell/appearance';
import {
  AboutContent,
  developerAvatarQueryKey,
} from '../../desktop/src/pages/settings/AboutSettings';
import { StartupPreview } from '../../desktop/src/app/StartupGate';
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
import { usePluginInstallProtection } from '../../desktop/src/pages/plugins/usePluginInstallProtection';
import {
  initialPluginPermissions,
  PluginPackageDetails,
  PluginPackageSummary,
  usePluginInstall,
  type PluginInspection,
} from '../../desktop/src/pages/plugins/PluginInstall';
import { CheckCatalogPluginUpdatesButton } from '../../desktop/src/pages/plugins/CatalogPluginUpdates';
import type {
  CatalogOffer,
  PluginPreferences,
} from '../../desktop/src/pages/plugins/plugin-management';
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

function MobileAnimationPreview() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <SettingRow
      id="setting-startup-preview"
      title="预览开屏动画"
      description="无需重启即可查看所选动画"
    >
      <Button variant="outline" outlineTone="accent" onClick={() => setOpen(true)}>
        预览
      </Button>
      {open && <StartupPreview mobile onClose={close} />}
    </SettingRow>
  );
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
            <header className="mobile-page-heading">
              <h1>设置</h1>
              <SettingsSearch
                category={sectionTitle}
                select={select}
                anchor={anchor}
                moving={moving || entering}
                detail={stage}
              />
            </header>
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
                  <Plugins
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

type StagedPackage = { id: string; inspection: PluginInspection };

function Plugins({
  plugins,
  notify,
  openConfiguration,
}: {
  plugins: InstalledPlugin[];
  notify: Notify;
  openConfiguration: (plugin: InstalledPlugin) => void;
}) {
  const protection = usePluginInstallProtection();
  const market = usePluginInstall(plugins, false);
  const offers = useQuery({
    queryKey: ['plugin-catalog-offers'],
    queryFn: () => call<CatalogOffer[]>('plugin_catalog_browse'),
    enabled: false,
  });
  const client = useQueryClient();
  const preferences = useQuery({
    queryKey: [pluginPrefsKey],
    queryFn: () => getSetting<PluginPreferences>(pluginPrefsKey),
  });
  const cache = useQuery({
    queryKey: ['mobile-cached-plugins'],
    queryFn: () => call<Array<PluginManifest & { managed: boolean }>>('plugin_cached_list'),
  });
  const [restoring, setRestoring] = useState('');
  const [uninstalling, setUninstalling] = useState(false);
  const [search, setSearch] = useState('');
  const installed = plugins.filter((plugin) => matchesPlugin(plugin, search));
  const offline = (cache.data ?? []).filter(
    (item) => supportsMobile(item) && !plugins.some((plugin) => plugin.id === item.id),
  );
  const [inspection, setInspection] = useState<StagedPackage | null>(null);
  const previous =
    inspection && plugins.find((plugin) => plugin.id === inspection.inspection.manifest.id);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [allowed, setAllowed] = useState(false);
  const [manage, setManage] = useState<InstalledPlugin | null>(null);
  const [busy, setBusy] = useState(false);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const checking = busy && !inspection && !manage && !restoring;
  function restore(id: string) {
    setRestoring(id);
    void perform(async () => {
      try {
        const done = await protection.run((password) =>
          call('plugin_catalog_restore', { id, password }),
        );
        if (done) {
          setSearch('');
          notify('插件已离线重装');
        }
      } finally {
        setRestoring('');
      }
    });
  }

  useEffect(() => {
    const id = inspection?.id;
    return () => {
      if (id) void call('plugin_cancel_install', { id }).catch(() => {});
    };
  }, [inspection?.id]);

  return (
    <>
      {protection.prompt}
      {market.dialog}
      <SettingGroup title="插件市场与更新">
        <SettingRow id="setting-catalog" {...settingCopy.market}>
          <Button variant="outline" busy={offers.isFetching} onClick={() => void offers.refetch()}>
            {offers.data ? '刷新目录' : '浏览'}
          </Button>
        </SettingRow>
        <QueryError error={offers.error} retry={offers.refetch} />
        {offers.data?.map((offer) => {
          const existing = plugins.find((item) => item.id === offer.id);
          const same = existing?.version === offer.version;
          return (
            <SettingRow key={offer.id} title={offer.name} description={offer.version}>
              <Button
                disabled={busy || !!market.busy || same}
                onClick={() => void market.choosePackage(offer)}
              >
                {same ? '已安装' : existing ? '更新' : '安装'}
              </Button>
            </SettingRow>
          );
        })}
        <QueryError error={preferences.error} retry={preferences.refetch} />
        <SettingRow
          id="setting-third-party-plugins"
          title={settingCopy.localPackages.title}
          description="允许安装或离线重装第三方插件。受信任的官方插件包可直接安装"
        >
          <Switch
            aria-label={settingCopy.localPackages.title}
            disabled={busy || !preferences.isSuccess}
            checked={!!preferences.data?.allowThirdParty}
            onChange={(event) => {
              const allowThirdParty = event.target.checked;
              void perform(async () => {
                const value = { ...preferences.data, allowThirdParty };
                await setSetting(pluginPrefsKey, value);
                client.setQueryData([pluginPrefsKey], value);
              });
            }}
          />
        </SettingRow>
        <SettingRow id="setting-plugin-update-check" {...settingCopy.autoUpdate}>
          <Switch
            aria-label={settingCopy.autoUpdate.title}
            disabled={!preferences.isSuccess || busy}
            checked={preferences.data?.autoCheckUpdates !== false}
            onChange={(e) => {
              const autoCheckUpdates = e.target.checked;
              void perform(async () => {
                const value = { ...preferences.data, autoCheckUpdates };
                await setSetting(pluginPrefsKey, value);
                client.setQueryData([pluginPrefsKey], value);
                client.setQueryData(['plugin-preferences'], value);
              });
            }}
          />
        </SettingRow>
        <SettingRow id="setting-catalog-plugin-updates" {...settingCopy.catalogUpdates}>
          <CheckCatalogPluginUpdatesButton />
        </SettingRow>
      </SettingGroup>
      <section
        id="setting-installed"
        className="installed-plugins"
        aria-labelledby="installed-plugins-heading"
      >
        <header className="installed-plugins-heading">
          <h3 id="installed-plugins-heading">已安装插件</h3>
          <ButtonGroup variant="outline" aria-label="已安装插件操作">
            <Button
              variant="outline"
              isIconOnly
              aria-label="刷新已安装插件"
              disabled={busy || !!market.busy}
              onClick={() =>
                void perform(async () => {
                  await Promise.all([
                    client.invalidateQueries({ queryKey: ['mobile-plugins'] }),
                    cache.refetch(),
                  ]);
                })
              }
            >
              <RefreshCw size={17} aria-hidden="true" />
            </Button>
            <Button
              id="setting-package"
              variant="outline"
              isIconOnly
              aria-label="安装插件"
              title="导入插件"
              disabled={!preferences.isSuccess || busy || !!market.busy}
              busy={checking}
              onClick={() =>
                void perform(async () => {
                  const next = await call<StagedPackage | null>('plugin_inspect');
                  if (!next) return;
                  if (
                    !supportsMobile(next.inspection.manifest) ||
                    (!next.inspection.managed && !preferences.data?.allowThirdParty)
                  ) {
                    await call('plugin_cancel_install', { id: next.id });
                    throw new Error(
                      !supportsMobile(next.inspection.manifest)
                        ? '此插件尚不支持手机端。'
                        : `请先开启「${settingCopy.localPackages.title}」。`,
                    );
                  }
                  setPermissions(initialPluginPermissions(next.inspection, plugins));
                  setAllowed(false);
                  setInspection(next);
                })
              }
            >
              <Upload size={17} />
            </Button>
          </ButtonGroup>
        </header>
        <div className="installed-plugins-panel">
          <PluginSearch label="搜索已安装的插件" value={search} onChange={setSearch} />
          <Table variant="secondary" className="installed-plugins-table">
            <Table.ScrollContainer>
              <Table.Content aria-label="已安装插件">
                <Table.Header className="sr-only">
                  <Table.Column isRowHeader>插件</Table.Column>
                  <Table.Column>管理</Table.Column>
                </Table.Header>
                <Table.Body
                  renderEmptyState={() => (search ? '没有找到相关插件。' : '还没有安装插件。')}
                >
                  {installed.map((plugin) => (
                    <Table.Row
                      data-plugin-id={plugin.id}
                      key={plugin.id}
                      id={plugin.id}
                      textValue={plugin.name}
                    >
                      <Table.Cell>
                        <PluginIdentity plugin={plugin} />
                        {!plugin.enabled && <Badge color="gray">已停用</Badge>}
                        {plugin.runtimeError && (
                          <p className="plugin-runtime-error" role="status">
                            {plugin.runtimeError.message}
                          </p>
                        )}
                      </Table.Cell>
                      <Table.Cell className="installed-plugin-actions">
                        <Button
                          variant="outline"
                          aria-label={'管理' + plugin.name}
                          disabled={busy || !!market.busy}
                          onClick={() => {
                            setManage(plugin);
                            setPermissions(plugin.grantedPermissions);
                          }}
                        >
                          管理
                        </Button>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        </div>
      </section>
      <QueryError error={cache.error} retry={cache.refetch} />
      {offline.length > 0 && (
        <SettingGroup title="可离线重装">
          {offline.map((item) => {
            const blocked = !item.managed && !preferences.data?.allowThirdParty;
            return (
              <SettingRow
                key={item.id}
                title={item.name}
                description={
                  blocked
                    ? `请先开启「${settingCopy.localPackages.title}」`
                    : item.version + ' · ' + item.id
                }
              >
                <Button
                  aria-label={`离线重装${item.name}`}
                  disabled={blocked || busy || !!market.busy}
                  busy={restoring === item.id}
                  onClick={() => restore(item.id)}
                >
                  离线重装
                </Button>
              </SettingRow>
            );
          })}
        </SettingGroup>
      )}
      <Dialog
        open={!!inspection}
        title={
          previous
            ? busy
              ? '正在更新插件'
              : '确认更新插件'
            : busy
              ? '正在安装插件'
              : '确认安装插件'
        }
        onOpenChange={(open) => {
          if (!open && !busy) setInspection(null);
        }}
      >
        {inspection && (
          <>
            <PluginPackageSummary
              result={inspection.inspection}
              previousVersion={previous?.version}
            />
            {busy && (
              <p role="status">
                正在校验安装包、编译插件并准备本地数据。首次安装可能需要一些时间。
              </p>
            )}
            {inspection.inspection.signature !== 'unsigned' &&
              inspection.inspection.warnings?.map((text) => (
                <p key={text} role="note">
                  {text}
                </p>
              ))}
            <PermissionOptions
              options={inspection.inspection.manifest.permissions}
              selected={permissions}
              change={setPermissions}
              disabled={busy}
            />
            {inspection.inspection.signature === 'unsigned' && (
              <SettingRow title="安装未签名的插件" description="请确认你信任此插件的来源。">
                <Switch
                  aria-label="确认安装未签名插件"
                  checked={allowed}
                  disabled={busy}
                  onChange={(event) => setAllowed(event.target.checked)}
                />
              </SettingRow>
            )}
            <PluginPackageDetails result={inspection.inspection} />
          </>
        )}
        <DialogFooter>
          <Button disabled={busy} onClick={() => setInspection(null)}>
            取消
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={inspection?.inspection.signature === 'unsigned' && !allowed}
            onClick={() => {
              if (!inspection) return;
              void perform(async () => {
                try {
                  const done = await protection.run((password) =>
                    call('plugin_install', {
                      id: inspection.id,
                      permissions,
                      allowUnsigned: allowed,
                      password,
                    }),
                  );
                  // Authentication happens before the native host consumes the staged file.
                  if (!done) return;
                  notify(previous ? '插件已更新' : '插件已安装');
                } catch (error) {
                  setInspection(null);
                  throw error;
                }
                setInspection(null);
              });
            }}
          >
            {previous ? (busy ? '更新中…' : '更新') : busy ? '安装中…' : '安装'}
          </Button>
        </DialogFooter>
      </Dialog>
      <UninstallPluginDialog
        name={uninstalling ? manage?.name : undefined}
        busy={busy}
        onClose={() => setUninstalling(false)}
        onConfirm={(purge) => {
          if (!manage) return;
          void perform(async () => {
            await call('plugin_uninstall', { id: manage.id, purge });
            setUninstalling(false);
            setManage(null);
            setSearch('');
            notify(purge ? '插件及其数据已清除' : '插件已卸载，数据已保留');
          });
        }}
      />
      <Dialog
        open={!!manage && !uninstalling}
        title={manage?.name ?? '管理插件'}
        onOpenChange={(open) => {
          if (!open && !busy) setManage(null);
        }}
      >
        {manage && (
          <>
            {manage.runtimeError && <p role="alert">{manage.runtimeError.message}</p>}
            {hasPluginSettings(manage) && (
              <Button
                onClick={() => {
                  setManage(null);
                  openConfiguration(manage);
                }}
              >
                插件设置
              </Button>
            )}
            <SettingRow title="启用插件" description={manage.id}>
              <Switch
                aria-label="启用插件"
                checked={manage.enabled}
                disabled={busy}
                onChange={(event) => {
                  const enabled = event.target.checked;
                  void perform(async () => {
                    await call('plugin_enable', { id: manage.id, enabled });
                    setManage({ ...manage, enabled });
                    notify(enabled ? '插件已启用' : '插件已停用');
                  });
                }}
              />
            </SettingRow>
            <PermissionOptions
              options={manage.permissions}
              selected={permissions}
              change={setPermissions}
              disabled={busy}
            />
            <PluginDataControls
              id={manage.id}
              notify={notify}
              disabled={busy || !permissions.includes('storage.own')}
            />
            <div className="mobile-inline-actions">
              <Button variant="danger" disabled={busy} onClick={() => setUninstalling(true)}>
                卸载
              </Button>
            </div>
          </>
        )}
        <DialogFooter>
          <Button
            variant="primary"
            busy={busy}
            onClick={() => {
              if (!manage) return;
              void perform(async () => {
                if (
                  permissions.length !== manage.grantedPermissions.length ||
                  permissions.some((permission) => !manage.grantedPermissions.includes(permission))
                ) {
                  await call('plugin_permissions', { id: manage.id, permissions });
                  notify('插件权限已更新');
                }
                setManage(null);
              });
            }}
          >
            完成
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

function PermissionOptions({
  options,
  selected,
  change,
  disabled,
}: {
  options: string[];
  selected: string[];
  change: (value: string[]) => void;
  disabled: boolean;
}) {
  return (
    <div className="permission-options">
      {options.map((permission) => (
        <SettingRow
          key={permission}
          title={permissionNames[permission]?.[0] ?? permission}
          description={permissionNames[permission]?.[1]}
        >
          <Switch
            aria-label={permissionNames[permission]?.[0] ?? permission}
            checked={selected.includes(permission)}
            disabled={disabled}
            onChange={(event) =>
              change(
                event.target.checked
                  ? [...selected, permission]
                  : selected.filter((item) => item !== permission),
              )
            }
          />
        </SettingRow>
      ))}
    </div>
  );
}

type DataInfo = { databaseSize: number; attachmentCount: number; attachmentBytes: number };
type Cleanup = {
  gracePeriodDays: number;
  candidateFiles: number;
  candidateBytes: number;
  deletedFiles: number;
  warnings: string[];
};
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
  const [integrity, setIntegrity] = useState('');
  const [scan, setScan] = useState<Cleanup>();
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
      <SettingGroup title="维护与清理">
        <SettingRow
          id="setting-integrity"
          title={settingCopy.integrity.title}
          description={integrity || settingCopy.integrity.description}
        >
          <Button
            variant="outline"
            disabled={!!busy}
            busy={busy === 'integrity'}
            onClick={() =>
              void run('integrity', async () => {
                const result = await call<{ ok: boolean }>('data_integrity');
                setIntegrity(result.ok ? '检查通过，数据完整。' : '发现问题，请保留当前备份。');
              })
            }
          >
            立即检查
          </Button>
        </SettingRow>
        <SettingRow id="setting-cache" {...settingCopy.clearCache}>
          <Button
            variant="outline"
            disabled={!!busy}
            busy={busy === 'cache'}
            onClick={() =>
              void run('cache', async () => {
                await call('cache_clear');
                client.removeQueries({ queryKey: developerAvatarQueryKey });
                notify('缓存已清理');
              })
            }
          >
            清理缓存
          </Button>
        </SettingRow>
        <SettingRow id="setting-orphans" {...settingCopy.attachments}>
          <Button
            variant="outline"
            disabled={!!busy}
            busy={busy === 'scan'}
            onClick={() =>
              void run('scan', async () => {
                setScan(await call<Cleanup>('attachment_cleanup', { dryRun: true }));
              })
            }
          >
            扫描
          </Button>
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="导出与恢复">
        <SettingRow id="setting-export-backup" {...settingCopy.exportBackup}>
          <Button
            variant="outline"
            disabled={!!busy}
            busy={busy === 'export'}
            onClick={() =>
              void run('export', async () => {
                if (await call<boolean>('backup_export')) notify('加密备份已导出');
              })
            }
          >
            导出
          </Button>
        </SettingRow>
        <SettingRow id="setting-restore" {...settingCopy.restoreBackup}>
          <Button
            variant="outline"
            disabled={!!busy}
            busy={busy === 'restore'}
            onClick={() =>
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
          >
            恢复
          </Button>
        </SettingRow>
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
        open={!!scan}
        title="遗留附件扫描"
        onOpenChange={(open) => {
          if (!open && !busy) setScan(undefined);
        }}
      >
        {scan && (
          <>
            <p>
              找到 {scan.candidateFiles} 个可清理文件，共 {size(scan.candidateBytes)}。
            </p>
            <p>仅清理超过 {scan.gracePeriodDays} 天且没有附件记录的文件。</p>
            {scan.warnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </>
        )}
        <DialogFooter>
          <Button disabled={!!busy} onClick={() => setScan(undefined)}>
            关闭
          </Button>
          <Button
            variant="danger"
            disabled={!scan?.candidateFiles}
            busy={busy === 'clean'}
            onClick={() =>
              void run('clean', async () => {
                const result = await call<Cleanup>('attachment_cleanup', { dryRun: false });
                setScan(undefined);
                await info.refetch();
                notify(`已清理 ${result.deletedFiles} 个文件`);
              })
            }
          >
            确认清理
          </Button>
        </DialogFooter>
      </Dialog>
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
      <SettingGroup title="语言与地区">
        <SettingRow id="setting-language" {...settingCopy.language}>
          <Badge color="gray">简体中文</Badge>
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="启动与退出">
        <SettingRow id="setting-restore-session" {...settingCopy.startup}>
          <Select
            className="general-setting-select"
            aria-label={settingCopy.startup.title}
            disabled={save.isPending || !startup.isSuccess}
            value={
              pages.some((page) => page.key === startup.data) ||
              startup.data === 'settings' ||
              startup.data === 'last'
                ? startup.data!
                : hideHome
                  ? 'last'
                  : 'home'
            }
            onChange={(e) => save.mutate({ key: 'ui.mobileStartup', value: e.target.value })}
          >
            {!hideHome && <option value="home">主页</option>}
            {pages.map((page) => (
              <option key={page.key} value={page.key}>
                {page.title}
              </option>
            ))}
            <option value="settings">设置</option>
            <option value="last">上次使用的应用</option>
          </Select>
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="性能">
        <SettingRow
          id="setting-retain-plugin-pages"
          title={settingCopy.pageCache.title}
          description={
            <span id="retain-plugin-pages-description">{settingCopy.pageCache.description}</span>
          }
        >
          <Toggle
            aria-describedby="retain-plugin-pages-description"
            checked={!!prefs.retainPluginPages}
            disabled={!ready}
            onChange={(retainPluginPages) => change({ retainPluginPages })}
          />
        </SettingRow>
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
  const hidden = new Set(Array.isArray(prefs.hiddenNavigation) ? prefs.hiddenNavigation : []);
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
      <SettingGroup
        id="setting-navigation"
        title="导航入口"
        description="隐藏入口不会删除插件或数据"
      >
        {!pages.length && <p className="mobile-secondary">启用带页面的插件后即可管理入口。</p>}
        {pages.map(({ key, title }) => (
          <SettingRow key={key} title={'显示' + title}>
            <Toggle
              checked={!hidden.has(key)}
              disabled={!ready}
              onChange={(show) => {
                const next = new Set(hidden);
                if (show) next.delete(key);
                else next.add(key);
                return setPreference({ hiddenNavigation: [...next] });
              }}
            />
          </SettingRow>
        ))}
      </SettingGroup>
      <SettingGroup id="setting-order" title="排列顺序">
        {!pages.length && <p className="mobile-secondary">启用带页面的插件后即可调整顺序。</p>}
        {pages.map(({ key, title }, index) => (
          <SettingRow key={key} title={title}>
            <div className="settings-reorder-actions">
              <Button
                variant="outline"
                isIconOnly
                aria-label={'上移' + title}
                disabled={!index || order.isPending}
                onClick={() => move(index, -1)}
              >
                <ArrowUp size={16} />
              </Button>
              <Button
                variant="outline"
                isIconOnly
                aria-label={'下移' + title}
                disabled={index === pages.length - 1 || order.isPending}
                onClick={() => move(index, 1)}
              >
                <ArrowDown size={16} />
              </Button>
            </div>
          </SettingRow>
        ))}
      </SettingGroup>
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
      <AboutContent version={app.data?.versionName ?? '…'} mobile />
      <QueryError error={app.error} retry={app.refetch} />
      <SettingGroup title="高级">
        <SettingRow id="setting-developer-options" {...settingCopy.developerOptions}>
          <Button variant="outline" aria-label="进入开发者选项" onClick={openDeveloper}>
            进入 <ChevronRight size={14} aria-hidden="true" />
          </Button>
        </SettingRow>
      </SettingGroup>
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
      <SettingGroup title="常规">
        <SettingRow id="setting-developer" {...settingCopy.developerMode}>
          <Switch
            aria-label={settingCopy.developerMode.title}
            disabled={!developer.isSuccess || toggle.isPending}
            checked={developer.data === true}
            onChange={async (event) => {
              const enabled = event.target.checked;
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
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="界面与引导">
        <MobileAnimationPreview />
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
      <SettingGroup title="运行诊断">
        <SettingRow
          id="setting-runtime"
          title="运行环境"
          description={'Android · Tauri 2 · Islune ' + (app.data?.versionName ?? '…')}
        />
        <SettingRow id="setting-plugin-system" title="插件系统">
          <span>
            {PLUGIN_SYSTEM.name} {PLUGIN_SYSTEM.version}
          </span>
        </SettingRow>
        <SettingRow title="本地存储">
          <span>SQLCipher</span>
        </SettingRow>
      </SettingGroup>
    </>
  );
}
