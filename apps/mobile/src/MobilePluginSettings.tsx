import type { PluginManifest } from '@islune/plugin-protocol';
import {
  Badge,
  Button,
  Dialog,
  DialogFooter,
  PageLoading,
  QueryError,
  SettingGroup,
  SettingRow,
  Switch,
} from '@islune/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { PluginDataControls } from '../../desktop/src/plugin-system/PluginData';
import {
  PermissionChoices,
  PluginIdentity,
  PluginSearch,
} from '../../desktop/src/pages/plugins/PluginControls';
import {
  InstalledPlugins,
  PluginUpdateSettings,
} from '../../desktop/src/pages/plugins/PluginManagementSections';
import { UninstallPluginDialog } from '../../desktop/src/pages/plugins/UninstallPluginDialog';
import { settingCopy } from '../../desktop/src/pages/settings/setting-copy';
import { usePluginInstallProtection } from '../../desktop/src/pages/plugins/usePluginInstallProtection';
import {
  initialPluginPermissions,
  PluginReview,
  usePluginInstall,
  type PluginInspection,
} from '../../desktop/src/pages/plugins/PluginInstall';
import {
  matchesPlugin,
  type CatalogOffer,
  type PluginPreferences,
} from '../../desktop/src/pages/plugins/plugin-management';
import {
  call,
  getSetting,
  declaresPluginSettings,
  pluginPrefsKey,
  setSetting,
  supportsMobile,
  type InstalledPlugin,
  type Notify,
} from './api';

type PluginAction =
  | 'refresh'
  | 'inspect'
  | 'install'
  | 'uninstall'
  | 'restore'
  | 'preferences'
  | 'toggle'
  | 'permissions';
type StagedPackage = { id: string; inspection: PluginInspection };

export function MobilePluginSettings({
  plugins,
  notify,
  openConfiguration,
}: {
  plugins: InstalledPlugin[];
  notify: Notify;
  openConfiguration: (plugin: InstalledPlugin) => void;
}) {
  const protection = usePluginInstallProtection();
  const market = usePluginInstall(plugins, false, { mobile: true });
  const offers = useQuery({
    queryKey: ['plugin-catalog-offers'],
    queryFn: () => call<CatalogOffer[]>('plugin_catalog_browse'),
    enabled: false,
    retry: false,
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
  const [marketOpen, setMarketOpen] = useState(false);
  const [marketSearch, setMarketSearch] = useState('');
  const available = (offers.data ?? []).filter((item) => matchesPlugin(item, marketSearch));
  const offline = (cache.data ?? []).filter(
    (item) => supportsMobile(item) && !plugins.some((plugin) => plugin.id === item.id),
  );
  const [inspection, setInspection] = useState<StagedPackage | null>(null);
  const previous =
    inspection && plugins.find((plugin) => plugin.id === inspection.inspection.manifest.id);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [allowed, setAllowed] = useState(false);
  const [manage, setManage] = useState<InstalledPlugin | null>(null);
  const [pending, setPending] = useState<PluginAction>();
  const busy = !!pending;
  const disabled = busy || !!market.busy;

  async function perform(operation: PluginAction, action: () => Promise<void>) {
    if (busy) return;
    setPending(operation);
    try {
      await action();
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setPending(undefined);
    }
  }

  function restore(id: string) {
    setRestoring(id);
    void perform('restore', async () => {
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
      <QueryError error={preferences.error} retry={preferences.refetch} />
      <PluginUpdateSettings
        mobile
        disabled={disabled || !preferences.isSuccess}
        allowThirdParty={!!preferences.data?.allowThirdParty}
        autoCheckUpdates={preferences.data?.autoCheckUpdates !== false}
        updatePreference={(patch) =>
          void perform('preferences', async () => {
            const value = { ...preferences.data, ...patch };
            await setSetting(pluginPrefsKey, value);
            client.setQueryData([pluginPrefsKey], value);
            client.setQueryData(['plugin-preferences'], value);
          })
        }
        marketDisabled={disabled}
        openMarket={() => {
          setMarketOpen(true);
          setMarketSearch('');
          if (!offers.isSuccess) void offers.refetch();
        }}
      />
      <Dialog
        title="插件市场"
        open={marketOpen}
        onOpenChange={(open) => {
          if (!market.busy) setMarketOpen(open);
        }}
      >
        <div className="mobile-plugin-market">
          <PluginSearch label="搜索插件" value={marketSearch} onChange={setMarketSearch} />
          <QueryError error={offers.error} retry={offers.refetch} />
          {offers.isFetching && !offers.data ? (
            <PageLoading label="正在加载目录插件" size={48} />
          ) : available.length ? (
            <ul className="plugin-market-list">
              {available.map((offer) => {
                const existing = plugins.find((item) => item.id === offer.id);
                const same = existing?.version === offer.version;
                return (
                  <li key={offer.id}>
                    <PluginIdentity plugin={{ ...offer, managed: true }} />
                    <Button
                      busy={market.inspectingOffer === offer.id}
                      disabled={disabled || offers.isFetching || same}
                      onClick={() => void market.choosePackage(offer)}
                    >
                      {same ? '已安装' : existing ? '更新' : '查看并安装'}
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : (
            !offers.isError && (
              <p className="mobile-secondary" role="status">
                {marketSearch.trim() ? '没有匹配的目录插件' : '当前没有适用的官方插件'}
              </p>
            )
          )}
        </div>
        <DialogFooter>
          <Button
            busy={offers.isFetching}
            disabled={disabled}
            onClick={() => void offers.refetch()}
          >
            刷新目录
          </Button>
          <Button variant="primary" disabled={!!market.busy} onClick={() => setMarketOpen(false)}>
            完成
          </Button>
        </DialogFooter>
      </Dialog>
      <InstalledPlugins
        mobile
        plugins={plugins}
        search={search}
        setSearch={setSearch}
        refresh={{
          disabled,
          busy: pending === 'refresh',
          run: () =>
            void perform('refresh', async () => {
              await Promise.all([
                client.invalidateQueries({ queryKey: ['mobile-plugins'] }),
                cache.refetch(),
              ]);
            }),
        }}
        install={{
          disabled: disabled || !preferences.isSuccess,
          busy: pending === 'inspect',
          run: () =>
            void perform('inspect', async () => {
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
            }),
        }}
        status={(plugin) => !plugin.enabled && <Badge color="gray">已停用</Badge>}
        actions={(plugin) => (
          <Button
            variant="outline"
            aria-label={'管理' + plugin.name}
            disabled={disabled}
            onClick={() => {
              setManage(plugin);
              setPermissions(plugin.grantedPermissions);
            }}
          >
            管理
          </Button>
        )}
      />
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
          <PluginReview
            mobile
            result={inspection.inspection}
            previousVersion={previous?.version}
            busy={pending === 'install'}
            grants={permissions}
            setGrants={setPermissions}
            unsignedAccepted={allowed}
            setUnsignedAccepted={setAllowed}
          />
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
              void perform('install', async () => {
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
        busy={pending === 'uninstall'}
        onClose={() => setUninstalling(false)}
        onConfirm={(purge) => {
          if (!manage) return;
          void perform('uninstall', async () => {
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
            <SettingRow title="启用插件" description={manage.id}>
              <Switch
                aria-label="启用插件"
                checked={manage.enabled}
                disabled={busy}
                onChange={(event) => {
                  const enabled = event.target.checked;
                  void perform('toggle', async () => {
                    await call('plugin_enable', { id: manage.id, enabled });
                    setManage({ ...manage, enabled });
                    notify(enabled ? '插件已启用' : '插件已停用');
                  });
                }}
              />
            </SettingRow>
            <PermissionChoices
              mobile
              requested={manage.permissions}
              selected={permissions}
              onChange={setPermissions}
              disabled={busy}
            />
            <PluginDataControls
              id={manage.id}
              notify={notify}
              disabled={busy || !permissions.includes('storage.own')}
            />
          </>
        )}
        <DialogFooter className="plugin-management-actions">
          <Button variant="danger" disabled={busy} onClick={() => setUninstalling(true)}>
            卸载
          </Button>
          {manage && declaresPluginSettings(manage) && (
            <Button
              disabled={busy || !manage.enabled}
              onClick={() => {
                setManage(null);
                openConfiguration(manage);
              }}
            >
              插件设置
            </Button>
          )}
          <Button
            variant="primary"
            busy={pending === 'permissions'}
            disabled={busy}
            onClick={() => {
              if (!manage) return;
              void perform('permissions', async () => {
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
