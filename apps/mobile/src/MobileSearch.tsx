import { Button, Dialog, IconButton, Input, Loading, QueryError } from '@islune/ui';
import type { PluginContribution, SearchResponse, SearchResult } from '@islune/plugin-protocol';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellDot, Command, LayoutGrid, Plus, Search, Settings2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRecentContent } from '../../desktop/src/services/recent';
import {
  call,
  hasPluginSettings,
  type InstalledPlugin,
  type Notify,
  type OpenResource,
  type PluginPage,
} from './api';
import { PluginIcon } from './Navigation';

const normalize = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase();

export function MobileSearch({
  open,
  setOpen,
  openResource,
  openConfiguration,
  plugins,
  commands,
  pages,
  notify,
  manage,
  shortcuts,
  capture,
  hideTrigger,
}: {
  hideTrigger?: boolean;
  open: boolean;
  setOpen: (value: boolean) => void;
  capture: () => void;
  shortcuts?: { inbox: () => void; unread: number };
  openResource: OpenResource;
  openConfiguration: (plugin: InstalledPlugin) => void;
  plugins: InstalledPlugin[];
  commands: PluginContribution[];
  pages: PluginPage[];
  notify: Notify;
  manage: () => void;
}) {
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const client = useQueryClient();
  const query = text.trim();
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(query), 180);
    return () => clearTimeout(timer);
  }, [query]);
  const results = useQuery({
    queryKey: ['mobile-search', term],
    queryFn: () => call<SearchResponse>('search_all', { query: term }),
    enabled: open && !!query && query === term,
    retry: false,
    gcTime: 0,
  });
  const recent = useRecentContent(plugins, open && !query);
  const providers = new Map(plugins.filter((p) => p.enabled).map((p) => [p.id, p]));
  const match = (value: string) => normalize(value).includes(normalize(query));
  const applications = pages.filter((p) => match([p.title, p.pluginId].join(' ')));
  const settings = plugins.filter(
    (plugin) =>
      hasPluginSettings(plugin) && (match(plugin.name + '设置') || match(plugin.name + ' 设置')),
  );
  const actions = commands.filter(
    (command) =>
      command.entrypoint &&
      providers.has(command.pluginId) &&
      match(
        [
          command.name,
          command.pluginId,
          command.description,
          providers.get(command.pluginId)?.name,
        ].join(' '),
      ),
  );
  const data = query === term && query ? results.data : undefined;
  const hits =
    (query ? data?.results : recent.data)?.filter((row) =>
      pages.some(
        (page) => page.pluginId === row.pluginId && (!row.pageId || row.pageId === page.id),
      ),
    ) ?? [];
  const failures = data?.failures.filter((item) => providers.has(item.pluginId)) ?? [];
  const showManagement = match('插件管理');
  const actionsInDock = [
    { label: '快速新建', icon: Plus, run: capture },
    ...(shortcuts
      ? [{ label: '通知中心', icon: shortcuts.unread ? BellDot : Bell, run: shortcuts.inbox }]
      : []),
  ].filter((item) => match(item.label));

  function close() {
    setOpen(false);
    setText('');
    setTerm('');
    setError('');
  }

  async function execute(command: PluginContribution) {
    if (busy || !command.entrypoint) return;
    setBusy(command.pluginId + ':' + command.id);
    setError('');
    try {
      const result = await call<{ pageId?: string } | null>('plugin_invoke', {
        id: command.pluginId,
        entrypoint: command.entrypoint,
        payload: null,
      });
      for (const key of ['mobile-search', 'recent-command', 'plugin-widget', 'notifications']) {
        void client.invalidateQueries({ queryKey: [key] });
      }
      close();
      if (
        result?.pageId &&
        pages.some((page) => page.pluginId === command.pluginId && page.id === result.pageId)
      ) {
        openResource(command.pluginId, undefined, result.pageId, undefined, command.id);
      } else notify('已执行“' + command.name + '”');
    } catch (error) {
      setError((error as Error).message || '插件命令执行失败');
    } finally {
      setBusy('');
    }
  }
  function renderHit(row: SearchResult) {
    const page = pages.find(
      (p) => p.pluginId === row.pluginId && (!row.pageId || row.pageId === p.id),
    );
    const excerpt = row.excerpt
      ?.trim()
      .replace(/(?:^|\s)\[\]$/, '')
      .trim();
    return (
      <Button
        key={JSON.stringify([row.pluginId, row.providerId, row.resourceType, row.id, row.pageId])}
        variant="ghost"
        disabled={!!busy}
        onClick={() => {
          close();
          openResource(row.pluginId, row.id, row.pageId, row.payload);
        }}
      >
        <PluginIcon name={page?.icon} size={18} />
        <span>
          <strong>{row.title || '未命名'}</strong>
          <small>{excerpt || page?.title}</small>
        </span>
      </Button>
    );
  }

  return (
    <>
      {hideTrigger ? null : shortcuts ? (
        <Button
          className="mobile-nav-button"
          variant="ghost"
          aria-label={shortcuts.unread ? '搜索，' + shortcuts.unread + ' 条未读通知' : '搜索'}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <Search size={21} aria-hidden="true" />
          <span>搜索</span>
          {!!shortcuts.unread && <i className="mobile-unread-dot" aria-hidden="true" />}
        </Button>
      ) : (
        <IconButton aria-label="全局搜索" onClick={() => setOpen(true)}>
          <Search size={20} />
        </IconButton>
      )}
      <Dialog
        open={open}
        title="全局搜索"
        onOpenChange={(v) => {
          if (!v && !busy) close();
        }}
      >
        <Input
          autoFocus
          aria-label="搜索应用和内容"
          placeholder="搜索应用、内容和命令"
          maxLength={512}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="mobile-results mobile-search-results">
          {!!actionsInDock.length && (
            <div className="mobile-search-shortcuts">
              {actionsInDock.map(({ label, icon: Icon, run }) => (
                <Button
                  key={label}
                  disabled={!!busy}
                  onClick={() => {
                    close();
                    run();
                  }}
                >
                  <Icon size={18} />
                  {label}
                </Button>
              ))}
            </div>
          )}
          {error && (
            <p className="mobile-error" role="alert">
              {error}
            </p>
          )}
          {query && (query !== term || results.isFetching) && <Loading />}
          {query && query === term && <QueryError error={results.error} retry={results.refetch} />}
          {!!hits.length && (
            <>
              <h3>{query ? '相关内容' : '最近访问'}</h3>
              {hits.map(renderHit)}
            </>
          )}
          {failures.map((row) => (
            <p key={row.pluginId + row.providerId} role="alert">
              {row.message}
            </p>
          ))}
          {!!applications.length && <h3>应用</h3>}
          {applications.map((item) => (
            <Button
              key={item.key}
              variant="ghost"
              disabled={!!busy}
              onClick={() => {
                close();
                openResource(item.pluginId, undefined, item.id);
              }}
            >
              <PluginIcon name={item.icon} size={18} />
              {item.title}
            </Button>
          ))}
          {!!actions.length && <h3>插件命令</h3>}
          {actions.map((command) => {
            const id = command.pluginId + ':' + command.id;
            return (
              <Button
                key={id}
                variant="ghost"
                disabled={!!busy}
                busy={busy === id}
                onClick={() => void execute(command)}
              >
                <Command size={18} />
                <span>
                  <strong>{command.name}</strong>
                  <small>{providers.get(command.pluginId)?.name}</small>
                </span>
              </Button>
            );
          })}
          {(showManagement || !!settings.length) && <h3>插件设置</h3>}
          {showManagement && (
            <Button
              variant="ghost"
              disabled={!!busy}
              onClick={() => {
                close();
                manage();
              }}
            >
              <LayoutGrid size={18} />
              插件管理
            </Button>
          )}
          {settings.map((plugin) => (
            <Button
              key={plugin.id}
              variant="ghost"
              disabled={!!busy}
              onClick={() => {
                close();
                openConfiguration(plugin);
              }}
            >
              <Settings2 size={18} />
              {plugin.name}设置
            </Button>
          ))}
          {data &&
            !showManagement &&
            !settings.length &&
            !applications.length &&
            !actions.length &&
            !actionsInDock.length &&
            !hits.length &&
            !failures.length && <p className="mobile-secondary">没有找到相关内容</p>}
        </div>
      </Dialog>
    </>
  );
}
