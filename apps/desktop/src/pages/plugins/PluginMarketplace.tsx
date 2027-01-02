import { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { useQuery } from '@tanstack/react-query';
import { Download, FolderOpen, RefreshCw } from 'lucide-react';
import { Badge, Button, ButtonGroup, PageLoading, QueryError, Tabs } from '@islune/ui';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { MarketTour } from '../../app/onboarding/MarketTour';
import { useMarketTour } from '../../app/onboarding/useMarketTour';
import { PluginIdentity, PluginSearch } from './PluginControls';
import { usePluginInstall } from './PluginInstall';
import { usePluginInstallProtection } from './usePluginInstallProtection';
import {
  matchesPlugin,
  usePluginChangeEvents,
  type InstalledPlugin,
  type CatalogOffer,
  type PluginCatalog,
} from './plugin-management';
import './plugins.css';

export default function PluginMarketplace() {
  const native = isTauri();
  const [search, setSearch] = useState('');
  const [lesson, setLesson] = useMarketTour();
  const [category, setCategory] = useState('catalog');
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
    inspectingOffer,
  } = usePluginInstall(installed, allowed && plugins.isSuccess);
  const offers = useQuery({
    queryKey: ['plugin-catalog-offers'],
    queryFn: () => call<CatalogOffer[]>('plugin_catalog_browse'),
    enabled: false,
    retry: false,
  });
  const local = catalog.data?.catalog ?? [];
  const listed = local.filter((plugin) => matchesPlugin(plugin, search));
  const available = (offers.data ?? []).filter(
    (offer) => !local.some((entry) => entry.id === offer.id) && matchesPlugin(offer, search),
  );
  const working = busy || installing !== null || !plugins.isSuccess;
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
      <Tabs
        selectedKey={category}
        onSelectionChange={(key) => {
          setCategory(String(key));
          if (lesson === 0) setLesson(1);
        }}
      >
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
              busy={offers.isFetching}
              disabled={!native || busy || installing !== null || offers.isFetching}
              onClick={() => void offers.refetch()}
            >
              <Download size={16} />
              {offers.isSuccess ? '重新获取官方目录' : '获取官方目录'}
            </Button>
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
          <QueryError error={offers.error} retry={offers.refetch} />
          <QueryError error={catalog.error} retry={catalog.refetch} />
          {native && catalog.isPending ? (
            <PageLoading className="plugin-market-state" size={64} label="正在加载目录插件" />
          ) : listed.length || available.length ? (
            <ul className="plugin-market-list">
              {listed.map((plugin) => {
                const current = installed.find((entry) => entry.id === plugin.id);
                const blocked = !current && !plugin.managed && !allowed;
                const offer =
                  !current && plugin.managed && offers.data?.find((item) => item.id === plugin.id);
                return (
                  <li key={plugin.id}>
                    <PluginIdentity
                      plugin={{
                        ...plugin,
                        version: current?.version ?? plugin.version,
                      }}
                    />
                    {offer && (
                      <Button
                        variant="ghost"
                        disabled={working}
                        onClick={() => void choosePackage(offer)}
                      >
                        重新下载
                      </Button>
                    )}
                    {current?.enabled ? (
                      <Badge color="gray">已启用</Badge>
                    ) : native ? (
                      <Button
                        disabled={working || blocked}
                        title={blocked ? '请在插件管理中开启本地插件包安装' : undefined}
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
                            await refresh();
                          })
                        }
                      >
                        {current ? '启用' : blocked ? '本地安装已关闭' : '离线重装'}
                      </Button>
                    ) : (
                      <Badge color="gray">已登记</Badge>
                    )}
                  </li>
                );
              })}
              {available.map((offer) => (
                <li key={offer.id}>
                  <PluginIdentity plugin={{ ...offer, managed: true }} />
                  <Button
                    busy={inspectingOffer === offer.id}
                    disabled={working}
                    onClick={() => void choosePackage(offer)}
                  >
                    查看并安装
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="plugin-market-state">
              {search.trim() ? (
                '没有匹配的目录插件'
              ) : (
                <div>
                  <p>
                    {offers.isFetching
                      ? '正在验证官方目录…'
                      : offers.isSuccess
                        ? '当前没有适用的官方插件'
                        : '获取官方目录，选择插件并确认权限后安装。'}
                  </p>
                  <p className="muted">
                    已有 .islune-plugin 文件？在插件管理中开启本地安装，再前往“本地插件包”导入。
                  </p>
                </div>
              )}
            </div>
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
                      const sameVersion = current?.version === manifest.version;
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
      {lesson !== null && (
        <MarketTour
          index={lesson}
          onChange={setLesson}
          local={category === 'third'}
          allowed={allowed}
        />
      )}
      {dialog}
      {protection.prompt}
    </main>
  );
}
