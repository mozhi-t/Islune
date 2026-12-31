import { PLUGIN_SYSTEM } from '@islune/plugin-protocol/system';
import { prepareCardDissolve } from '../../app/card-particles';
import { useMarketTourLauncher } from '../../app/onboarding/useMarketTour';
import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { isTauri } from '@tauri-apps/api/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Ellipsis, RefreshCw } from 'lucide-react';
import {
  Badge,
  Button,
  ButtonGroup,
  Checkbox,
  Dialog,
  DialogFooter,
  Dropdown,
  Label,
  PageLoading,
  QueryError,
  SettingGroup,
  SettingRow,
  Sheet,
  Table,
  Toggle,
} from '@islune/ui';
import { call, settings } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { PluginDataControls } from '../../plugin-system/PluginData';
import { PermissionChoices, PluginIdentity, PluginSearch } from './PluginControls';
import { usePluginInstall } from './PluginInstall';
import { PluginSettingsPanel } from './PluginSettingsPanel';
import { CheckCatalogPluginUpdatesButton, useCatalogPluginUpdates } from './CatalogPluginUpdates';
import {
  matchesPlugin,
  pluginPreferencesKey,
  type InstalledPlugin,
  type PluginPreferences,
  type PluginUpdates,
} from './plugin-management';
import './plugins.css';

type ManagementAction = 'settings' | 'permissions' | 'uninstall';
type ManagementPanel =
  | { action: 'settings'; id: string; open: boolean; revision: number }
  | {
      action: 'permissions';
      id: string;
      name: string;
      open: boolean;
      requested: string[];
      grants: string[];
    }
  | { action: 'uninstall'; id: string };

export default function Plugins() {
  const native = isTauri();
  const launchMarketTour = useMarketTourLauncher();
  const location = useLocation();
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const plugins = useQuery({
    queryKey: ['plugins'],
    queryFn: () => call<InstalledPlugin[]>('plugin_list'),
    enabled: native,
  });
  const preferences = useQuery({
    queryKey: ['plugin-preferences'],
    queryFn: () => settings.get<PluginPreferences>(pluginPreferencesKey),
    enabled: native,
  });
  const allowThirdParty = preferences.data?.allowThirdParty === true;
  const autoCheckUpdates = preferences.data?.autoCheckUpdates !== false;
  const catalogUpdates = useCatalogPluginUpdates();
  const updates = useQuery({
    queryKey: ['plugin-updates'],
    queryFn: () => call<PluginUpdates>('plugin_updates'),
    enabled: native && allowThirdParty && autoCheckUpdates,
    refetchOnWindowFocus: autoCheckUpdates,
    staleTime: 60_000,
  });
  const list = plugins.data ?? [];
  const {
    choosePackage,
    dialog,
    busy: installing,
  } = usePluginInstall(list, allowThirdParty && plugins.isSuccess, { buttonVariant: 'outline' });
  const [search, setSearch] = useState('');
  const [panel, setPanel] = useState<ManagementPanel | null>(null);
  const [purge, setPurge] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = list.find((plugin) => plugin.id === panel?.id);
  const permissionPanel = panel?.action === 'permissions' ? panel : null;
  const disabled = busy || installing !== null;
  const showSettings = useCallback((id: string) => {
    setPanel((previous) => ({
      action: 'settings',
      id,
      open: true,
      revision: previous?.action === 'settings' ? previous.revision + 1 : 0,
    }));
  }, []);
  useEffect(() => {
    if (typeof location.state?.pluginSettingsId === 'string') {
      showSettings(location.state.pluginSettingsId);
    }
  }, [location.key, location.state, showSettings]);

  function manage(plugin: InstalledPlugin, action: ManagementAction) {
    if (action === 'settings') {
      showSettings(plugin.id);
      return;
    }
    if (action === 'permissions') {
      const requested = plugin.permissions ?? [];
      setPanel({
        action,
        id: plugin.id,
        name: plugin.name,
        open: true,
        requested,
        grants: plugin.grantedPermissions ?? requested,
      });
      return;
    }
    setPurge(false);
    setPanel({ action, id: plugin.id });
  }
  function closePermissions() {
    if (!permissionPanel?.open) return;
    setPanel((active) =>
      active === permissionPanel ? { ...permissionPanel, open: false } : active,
    );
  }
  async function run(operation: () => Promise<unknown>, success?: string) {
    if (busy) return false;
    setBusy(true);
    try {
      await operation();
      if (success) notify(success);
      return true;
    } catch (error) {
      notify((error as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }
  function updatePreference(patch: PluginPreferences) {
    void run(async () => {
      await settings.set(pluginPreferencesKey, { ...preferences.data, ...patch });
      await preferences.refetch();
    });
  }
  function openMarket() {
    launchMarketTour();
    if (!native)
      window.open('/?window=marketplace', 'islune-marketplace', 'popup,width=900,height=680');
    else void run(() => call('plugin_market_open'));
  }
  function enable(plugin: InstalledPlugin, enabled: boolean) {
    void run(async () => {
      await call('plugin_enable', { id: plugin.id, enabled });
      await plugins.refetch();
    });
  }
  const filtered = list.filter((plugin) => matchesPlugin(plugin, search));
  const refresh = async () => {
    await plugins.refetch();
    if (allowThirdParty) await updates.refetch();
  };
  const panelName = permissionPanel?.name ?? current?.name;
  const title = panelName && `${panelName}${panelName.endsWith('插件') ? '' : '插件'}`;
  return (
    <>
      <QueryError retryVariant="outline" error={preferences.error} retry={preferences.refetch} />
      <SettingGroup
        title="插件市场与更新"
        description={PLUGIN_SYSTEM.name + ' ' + PLUGIN_SYSTEM.version}
      >
        <SettingRow
          id="setting-plugin-market"
          title="插件市场"
          description="浏览已登记的插件和本地安装包"
        >
          <Button variant="outline" onClick={openMarket} disabled={disabled}>
            浏览
          </Button>
        </SettingRow>
        <SettingRow
          id="setting-third-party-plugins"
          title="允许安装本地插件包"
          description="允许导入本地包、从离线缓存恢复插件，并检查已配置的第三方签名源"
        >
          <Toggle
            checked={allowThirdParty}
            disabled={!native || preferences.isPending || disabled}
            onChange={(value) => updatePreference({ allowThirdParty: value })}
          />
        </SettingRow>
        <SettingRow
          id="setting-plugin-update-check"
          title="自动检测插件更新"
          description="定期检查已授权的发布源和本地市场目录中的新版本"
        >
          <Toggle
            checked={autoCheckUpdates}
            disabled={!native || preferences.isPending || disabled}
            onChange={(value) => updatePreference({ autoCheckUpdates: value })}
          />
        </SettingRow>
        <SettingRow id="setting-catalog-plugin-updates" title="目录插件更新">
          <CheckCatalogPluginUpdatesButton />
        </SettingRow>
      </SettingGroup>
      <section
        id="setting-installed-plugins"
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
              title="刷新已安装插件"
              disabled={!native || plugins.isFetching}
              onClick={() => void refresh()}
            >
              <RefreshCw size={16} />
            </Button>
            <Button
              variant="outline"
              isIconOnly
              aria-label="导入插件"
              title="导入插件"
              disabled={!allowThirdParty || !plugins.isSuccess || disabled}
              onClick={() => void choosePackage()}
            >
              <ButtonGroup.Separator />
              <Download size={15} />
            </Button>
          </ButtonGroup>
        </header>
        <div className="installed-plugins-panel">
          <PluginSearch label="搜索已安装的插件" value={search} onChange={setSearch} />
          {native && (
            <QueryError retryVariant="outline" error={plugins.error} retry={plugins.refetch} />
          )}
          {allowThirdParty && (
            <QueryError retryVariant="outline" error={updates.error} retry={updates.refetch} />
          )}
          {native && plugins.isPending ? (
            <PageLoading size={64} label="正在加载已安装的插件" />
          ) : (
            <Table variant="secondary" className="installed-plugins-table">
              <Table.ScrollContainer>
                <Table.Content aria-label="已安装插件">
                  <Table.Header className="sr-only">
                    <Table.Column isRowHeader>插件</Table.Column>
                    <Table.Column>管理</Table.Column>
                  </Table.Header>
                  <Table.Body
                    renderEmptyState={() => (search ? '没有匹配的已安装插件' : '暂无已安装插件')}
                  >
                    {filtered.map((plugin) => {
                      const update = allowThirdParty ? updates.data?.[plugin.id] : undefined;
                      const catalogUpdate = catalogUpdates.data?.find(({ id }) => id === plugin.id);
                      return (
                        <Table.Row data-plugin-id={plugin.id} id={plugin.id} key={plugin.id}>
                          <Table.Cell>
                            <PluginIdentity plugin={plugin} />
                            {update && <Badge>可更新至 v{update.version}</Badge>}
                            {catalogUpdate && <Badge>可更新至 v{catalogUpdate.version}</Badge>}
                            {plugin.runtimeError && (
                              <p className="plugin-runtime-error" role="status">
                                {plugin.runtimeError.message}
                              </p>
                            )}
                          </Table.Cell>
                          <Table.Cell className="installed-plugin-actions">
                            <PluginActions
                              plugin={plugin}
                              disabled={disabled}
                              canEnable={native}
                              onEnable={(enabled) => enable(plugin, enabled)}
                              onManage={(action) => manage(plugin, action)}
                              onUpdate={update ? () => void choosePackage(update.path) : undefined}
                            />
                          </Table.Cell>
                        </Table.Row>
                      );
                    })}
                  </Table.Body>
                </Table.Content>
              </Table.ScrollContainer>
            </Table>
          )}
        </div>
      </section>
      {current && panel?.action === 'settings' && (
        <PluginSettingsPanel
          key={`${current.id}:${panel.revision}`}
          plugin={current}
          title={`${title}设置`}
          open={panel.open}
          onClose={() =>
            setPanel((active) =>
              active === panel && panel.open ? { ...panel, open: false } : active,
            )
          }
          onExited={() => setPanel((active) => (active === panel && !panel.open ? null : active))}
        />
      )}
      {permissionPanel && (
        <Sheet
          closeButtonVariant="outline"
          placement="right"
          open={permissionPanel.open}
          onOpenChange={(open) => {
            if (!open && !busy) closePermissions();
          }}
          onAnimationEnd={(open) => {
            if (!open)
              setPanel((active) =>
                active === permissionPanel && !permissionPanel.open ? null : active,
              );
          }}
          title={`${title ?? '插件'}-权限管理`}
          footer={
            <Button
              variant="outline"
              outlineTone="accent"
              busy={busy}
              disabled={!native || !permissionPanel.requested.length}
              onClick={() =>
                permissionPanel.open &&
                void run(async () => {
                  await call('plugin_permissions', {
                    id: permissionPanel.id,
                    permissions: permissionPanel.grants,
                  });
                  await plugins.refetch();
                  closePermissions();
                }, '权限已更新')
              }
            >
              保存权限
            </Button>
          }
        >
          <PermissionChoices
            requested={permissionPanel.requested}
            selected={permissionPanel.grants}
            onChange={(grants) =>
              setPanel((active) =>
                active === permissionPanel && permissionPanel.open
                  ? { ...permissionPanel, grants }
                  : active,
              )
            }
            disabled={busy || !native}
          />
          <PluginDataControls
            id={permissionPanel.id}
            notify={notify}
            disabled={busy || !native || !permissionPanel.grants.includes('storage.own')}
          />
        </Sheet>
      )}
      <Dialog
        closeButtonVariant="outline"
        open={Boolean(current && panel?.action === 'uninstall')}
        onOpenChange={(open) => {
          if (!open && !busy) setPanel(null);
        }}
        title={`卸载${current?.name ?? '插件'}`}
        description={
          purge
            ? '卸载将清除插件设置、业务数据和本机专属文件夹。云端文件和已有备份会保留。'
            : '保留数据和设置，重新安装后可继续使用。'
        }
      >
        <Checkbox
          className="plugin-permission"
          aria-label="保留插件数据和设置"
          checked={!purge}
          disabled={busy}
          onChange={(event) => setPurge(!event.target.checked)}
        >
          保留插件数据和设置
        </Checkbox>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setPanel(null)}>
            取消
          </Button>
          <Button
            variant="outline"
            outlineTone="danger"
            busy={busy}
            onClick={() =>
              current &&
              void run(
                async () => {
                  const row = document.querySelector<HTMLElement>(
                    '.installed-plugins-table [data-plugin-id="' + CSS.escape(current.id) + '"]',
                  );
                  const play = row && prepareCardDissolve(row);
                  await call('plugin_uninstall', { id: current.id, purge });
                  play?.();
                  setPanel(null);
                  await plugins.refetch();
                },
                purge ? '插件及其数据已清除' : '插件已卸载，数据已保留',
              )
            }
          >
            确认卸载
          </Button>
        </DialogFooter>
      </Dialog>
      {dialog}
    </>
  );
}

function PluginActions({
  plugin,
  disabled,
  canEnable,
  onEnable,
  onManage,
  onUpdate,
}: {
  plugin: InstalledPlugin;
  disabled: boolean;
  canEnable: boolean;
  onEnable: (enabled: boolean) => void;
  onManage: (action: ManagementAction) => void;
  onUpdate?: () => void;
}) {
  const actions = [
    { id: 'settings', label: '设置', run: () => onManage('settings') },
    { id: 'permissions', label: '权限', run: () => onManage('permissions') },
    {
      id: 'uninstall',
      label: '卸载',
      run: () => onManage('uninstall'),
      disabled: !canEnable,
    },
    ...(onUpdate ? [{ id: 'update', label: '更新', run: onUpdate }] : []),
  ];
  return (
    <>
      <div className="plugin-actions-inline">
        <Toggle
          aria-label={`启用${plugin.name}`}
          checked={Boolean(plugin.enabled)}
          disabled={!canEnable || disabled}
          onChange={onEnable}
        />
        {actions.map((action) => (
          <Button
            key={action.id}
            variant="outline"
            aria-label={`${plugin.name} · ${action.label}`}
            disabled={disabled || action.disabled}
            onClick={action.run}
          >
            {action.label}
          </Button>
        ))}
      </div>
      <div className="plugin-actions-menu">
        <Dropdown>
          <Button variant="outline" aria-label={`${plugin.name} · 更多选项`} disabled={disabled}>
            <Ellipsis size={19} />
          </Button>
          <Dropdown.Popover placement="bottom end">
            <Dropdown.Menu
              aria-label={`${plugin.name} · 管理`}
              disabledKeys={actions
                .filter((action) => action.disabled)
                .map((action) => action.id)
                .concat(canEnable ? [] : ['enable'])}
              onAction={(key) => {
                if (key === 'enable') onEnable(!plugin.enabled);
                else actions.find((action) => action.id === key)?.run();
              }}
            >
              <Dropdown.Item id="enable">
                <Label>{plugin.enabled ? '停用' : '启用'}</Label>
              </Dropdown.Item>
              {actions.map((action) => (
                <Dropdown.Item
                  id={action.id}
                  key={action.id}
                  variant={action.id === 'uninstall' ? 'danger' : 'default'}
                >
                  <Label>{action.label}</Label>
                </Dropdown.Item>
              ))}
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>
      </div>
    </>
  );
}
