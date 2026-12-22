import { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { useQuery } from '@tanstack/react-query';
import { Download, FolderOpen, RefreshCw } from 'lucide-react';
import { Badge, Button, ButtonGroup, PageLoading, QueryError, Tabs } from '@islune/ui';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { PluginIdentity, PluginSearch } from './PluginControls';
import { usePluginInstall } from './PluginInstall';
import { usePluginInstallProtection } from './usePluginInstallProtection';
import {
  matchesPlugin,
  usePluginChangeEvents,
  type InstalledPlugin,
  type PluginCatalog,
} from './plugin-management';
import './plugins.css';

export default function PluginMarketplace() {
  const native = isTauri();
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const notify = useAppStore((state) => state.notify);
  const protection = usePluginInstallProtection();
  usePluginChangeEvents();
  const catalog = useQuery({
    queryKey: ['plugin-catalog'],
    queryFn: () => call<PluginCatalog>('plugin_market_catalog'),
    enabled: native,
  });
  const plugins = useQuery({
    queryKey: ['plugins'],
    queryFn: () => call<InstalledPlugin[]>('plugin_list'),
    enabled: native,
  });
  const installed = plugins.data ?? [];
  const allowed = catalog.data?.allowThirdParty === true;
  const refreshing = catalog.isFetching || plugins.isFetching;
  const {
    choosePackage,
    dialog,
    busy: installing,
  } = usePluginInstall(installed, allowed && plugins.isSuccess);
  const listed = (catalog.data?.catalog ?? []).filter((plugin) => matchesPlugin(plugin, search));
  const thirdParty = (catalog.data?.thirdParty ?? []).filter((item) =>
    matchesPlugin(item.manifest, search),
  );

  async function refresh() {
    await Promise.all([catalog.refetch(), plugins.refetch()]);
  }

  async function run(operation: () => Promise<unknown>) {
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="plugin-marketplace">
      <h1>插件市场</h1>
      <PluginSearch label="搜索插件" value={search} onChange={setSearch} />
      <QueryError error={plugins.error} retry={plugins.refetch} />
      <Tabs defaultSelectedKey="catalog">
        <Tabs.ListContainer>
          <Tabs.List aria-label="插件市场分类">
            <Tabs.Tab id="catalog">
              目录插件
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="third">
              本地插件包
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>
        <Tabs.Panel id="catalog">
          <div className="plugin-market-toolbar">
            <Button
              isIconOnly
              aria-label="刷新目录插件"
              title="刷新目录插件"
              disabled={!native || refreshing}
              onClick={() => void refresh()}
            >
              <RefreshCw size={16} />
            </Button>
          </div>
          <QueryError error={catalog.error} retry={catalog.refetch} />
          {native && catalog.isPending ? (
            <PageLoading className="plugin-market-state" size={64} label="正在加载目录插件" />
          ) : listed.length ? (
            <ul className="plugin-market-list">
              {listed.map((plugin) => {
                const current = installed.find((entry) => entry.id === plugin.id);
                return (
                  <li key={plugin.id}>
                    <PluginIdentity
                      plugin={{
                        ...plugin,
                        managed: true,
                        version: current?.version ?? plugin.version,
                      }}
                    />
                    {current?.enabled ? (
                      <Badge color="gray">已启用</Badge>
                    ) : native ? (
                      <Button
                        disabled={busy || !plugins.isSuccess}
                        onClick={() =>
                          void run(async () => {
                            if (current)
                              await call('plugin_enable', { id: plugin.id, enabled: true });
                            else if (
                              !(await protection.run((password) =>
                                call('plugin_catalog_restore', { id: plugin.id, password }),
                              ))
                            )
                              return;
                            await plugins.refetch();
                          })
                        }
                      >
                        {current ? '启用' : '安装'}
                      </Button>
                    ) : (
                      <Badge color="gray">已登记</Badge>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="plugin-market-state">没有匹配的目录插件</p>
          )}
        </Tabs.Panel>
        <Tabs.Panel id="third">
          <QueryError error={catalog.error} retry={catalog.refetch} />
          {native && catalog.isPending ? (
            <PageLoading className="plugin-market-state" size={64} label="正在加载插件目录" />
          ) : (
            !catalog.error &&
            (allowed ? (
              <>
                <div className="plugin-market-toolbar">
                  <ButtonGroup variant="secondary" aria-label="本地插件包操作">
                    <Button
                      isIconOnly
                      aria-label="刷新本地插件包"
                      title="刷新本地插件包"
                      disabled={refreshing}
                      onClick={() => void refresh()}
                    >
                      <RefreshCw size={16} />
                    </Button>
                    <Button
                      isIconOnly
                      aria-label="导入插件"
                      title="导入插件"
                      disabled={!plugins.isSuccess || installing !== null}
                      onClick={() => void choosePackage()}
                    >
                      <ButtonGroup.Separator />
                      <Download size={15} />
                    </Button>
                  </ButtonGroup>
                </div>
                {thirdParty.length ? (
                  <ul className="plugin-market-list">
                    {thirdParty.map(({ manifest, path }) => {
                      const current = installed.find((entry) => entry.id === manifest.id);
                      const sameVersion =
                        current?.version === manifest.version &&
                        !(
                          current?.managed &&
                          !current.manifest?.systemVersion &&
                          manifest.systemVersion
                        );
                      return (
                        <li key={manifest.id}>
                          <PluginIdentity plugin={manifest} />
                          {sameVersion ? (
                            <Badge color="gray">已安装</Badge>
                          ) : (
                            <Button
                              disabled={plugins.isPending || installing !== null}
                              onClick={() => void choosePackage(path)}
                            >
                              {current ? '检查更新' : '安装'}
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : search.trim() ? (
                  <p className="plugin-market-state">没有匹配的本地插件包</p>
                ) : (
                  <div className="plugin-market-state">
                    <div>
                      <p>将插件包放入目录后，刷新即可浏览</p>
                      <Button
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void run(() => call('plugin_open_market_directory'))}
                      >
                        <FolderOpen size={15} />
                        打开插件包目录
                      </Button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className="plugin-market-state">本地插件包安装已关闭</p>
            ))
          )}
        </Tabs.Panel>
      </Tabs>
      {dialog}
      {protection.prompt}
    </main>
  );
}
