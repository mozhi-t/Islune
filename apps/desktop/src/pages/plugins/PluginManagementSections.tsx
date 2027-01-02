import type { ReactNode } from 'react';
import {
  Button,
  ButtonGroup,
  PageLoading,
  SettingGroup,
  SettingRow,
  Table,
  Toggle,
} from '@islune/ui';
import { Download, RefreshCw, Upload } from 'lucide-react';
import { settingCopy } from '../settings/setting-copy';
import { CheckCatalogPluginUpdatesButton } from './CatalogPluginUpdates';
import { PluginIdentity, PluginSearch } from './PluginControls';
import { matchesPlugin, type InstalledPlugin, type PluginPreferences } from './plugin-management';

export function PluginUpdateSettings({
  mobile,
  allowThirdParty,
  autoCheckUpdates,
  disabled,
  marketDisabled,
  openMarket,
  updatePreference,
}: {
  mobile?: boolean;
  allowThirdParty: boolean;
  autoCheckUpdates: boolean;
  disabled: boolean;
  marketDisabled: boolean;
  openMarket: () => void;
  updatePreference: (change: PluginPreferences) => void;
}) {
  return (
    <SettingGroup title="插件市场与更新">
      <SettingRow id={mobile ? 'setting-catalog' : 'setting-plugin-market'} {...settingCopy.market}>
        <Button variant="outline" onClick={openMarket} disabled={marketDisabled}>
          浏览
        </Button>
      </SettingRow>
      <SettingRow
        id="setting-third-party-plugins"
        {...settingCopy.localPackages}
        description={
          mobile
            ? '允许从本地安装和恢复第三方插件。受信任的官方插件包可直接安装'
            : settingCopy.localPackages.description
        }
      >
        <Toggle
          aria-label={settingCopy.localPackages.title}
          checked={allowThirdParty}
          disabled={disabled}
          onChange={(value) => updatePreference({ allowThirdParty: value })}
        />
      </SettingRow>
      <SettingRow id="setting-plugin-update-check" {...settingCopy.autoUpdate}>
        <Toggle
          aria-label={settingCopy.autoUpdate.title}
          checked={autoCheckUpdates}
          disabled={disabled}
          onChange={(value) => updatePreference({ autoCheckUpdates: value })}
        />
      </SettingRow>
      <SettingRow id="setting-catalog-plugin-updates" {...settingCopy.catalogUpdates}>
        <CheckCatalogPluginUpdatesButton />
      </SettingRow>
    </SettingGroup>
  );
}

type ToolbarAction = {
  run: () => void;
  disabled: boolean;
  busy?: boolean;
};

export function InstalledPlugins<T extends InstalledPlugin>({
  mobile,
  plugins,
  search,
  setSearch,
  refresh,
  install,
  loading,
  children,
  status,
  actions,
}: {
  mobile?: boolean;
  plugins: T[];
  search: string;
  setSearch: (value: string) => void;
  refresh: ToolbarAction;
  install: ToolbarAction;
  loading?: boolean;
  children?: ReactNode;
  status: (plugin: T) => ReactNode;
  actions: (plugin: T) => ReactNode;
}) {
  const filtered = plugins.filter((plugin) => matchesPlugin(plugin, search));
  return (
    <section
      id={mobile ? 'setting-installed' : 'setting-installed-plugins'}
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
            disabled={refresh.disabled}
            busy={refresh.busy}
            onClick={refresh.run}
          >
            <RefreshCw size={16} />
          </Button>
          <Button
            variant="outline"
            isIconOnly
            id={mobile ? 'setting-package' : undefined}
            aria-label={mobile ? '安装插件' : '导入插件'}
            title="导入插件"
            disabled={install.disabled}
            busy={install.busy}
            onClick={install.run}
          >
            <ButtonGroup.Separator />
            {mobile ? <Upload size={16} /> : <Download size={15} />}
          </Button>
        </ButtonGroup>
      </header>
      <div className="installed-plugins-panel">
        <PluginSearch label="搜索已安装的插件" value={search} onChange={setSearch} />
        {children}
        {loading ? (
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
                  {filtered.map((plugin) => (
                    <Table.Row
                      data-plugin-id={plugin.id}
                      id={plugin.id}
                      key={plugin.id}
                      textValue={plugin.name}
                    >
                      <Table.Cell>
                        <PluginIdentity plugin={plugin} />
                        {status(plugin)}
                        {plugin.runtimeError && (
                          <p className="plugin-runtime-error" role="status">
                            {plugin.runtimeError.message}
                          </p>
                        )}
                      </Table.Cell>
                      <Table.Cell className="installed-plugin-actions">
                        {actions(plugin)}
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        )}
      </div>
    </section>
  );
}
