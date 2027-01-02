import { Button, IconButton, QueryError } from '@islune/ui';
import { Box, resolveIcon } from '@islune/ui/icons';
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
import { CommandDialog, CommandGroup, CommandRow } from '../../desktop/src/shell/CommandDialog';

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
      <CommandRow
        key={JSON.stringify([row.pluginId, row.providerId, row.resourceType, row.id, row.pageId])}
        icon={resolveIcon(page?.icon) ?? Box}
        title={row.title || '未命名'}
        description={query ? excerpt || page?.title : undefined}
        disabled={!!busy}
        onClick={() => {
          close();
          openResource(row.pluginId, row.id, row.pageId, row.payload);
        }}
      />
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
      <CommandDialog
        open={open}
        search={text}
        onSearchChange={setText}
        maxLength={512}
        autoFocusSearch={false}
        busy={!!busy}
        onOpenChange={(value) => {
          if (!value && !busy) close();
        }}
      >
        {error && (
          <p className="command-status mobile-error" role="alert">
            {error}
          </p>
        )}
        {!!actionsInDock.length && (
          <CommandGroup title="快捷操作">
            {actionsInDock.map(({ label, icon, run }) => (
              <CommandRow
                key={label}
                icon={icon}
                title={label}
                disabled={!!busy}
                onClick={() => {
                  close();
                  run();
                }}
              />
            ))}
          </CommandGroup>
        )}
        {!!hits.length && (
          <CommandGroup title={query ? '相关内容' : '最近访问'}>{hits.map(renderHit)}</CommandGroup>
        )}
        {!!applications.length && (
          <CommandGroup title="应用">
            {applications.map((item) => (
              <CommandRow
                key={item.key}
                icon={resolveIcon(item.icon) ?? Box}
                title={item.title}
                disabled={!!busy}
                onClick={() => {
                  close();
                  openResource(item.pluginId, undefined, item.id);
                }}
              />
            ))}
          </CommandGroup>
        )}
        {!!actions.length && (
          <CommandGroup title="插件命令">
            {actions.map((command) => {
              const id = command.pluginId + ':' + command.id;
              return (
                <CommandRow
                  key={id}
                  icon={resolveIcon(command.icon) ?? Command}
                  title={command.name}
                  description={
                    busy === id
                      ? '正在执行…'
                      : command.description || providers.get(command.pluginId)?.name
                  }
                  disabled={!!busy}
                  onClick={() => void execute(command)}
                />
              );
            })}
          </CommandGroup>
        )}
        {(showManagement || !!settings.length) && (
          <CommandGroup title="插件设置">
            {showManagement && (
              <CommandRow
                icon={LayoutGrid}
                title="插件管理"
                disabled={!!busy}
                onClick={() => {
                  close();
                  manage();
                }}
              />
            )}
            {settings.map((plugin) => (
              <CommandRow
                key={plugin.id}
                icon={Settings2}
                title={plugin.name + '设置'}
                disabled={!!busy}
                onClick={() => {
                  close();
                  openConfiguration(plugin);
                }}
              />
            ))}
          </CommandGroup>
        )}
        {query && (query !== term || results.isFetching) && (
          <p className="command-status" role="status">
            正在搜索…
          </p>
        )}
        {query && query === term && <QueryError error={results.error} retry={results.refetch} />}
        {failures.map((row) => (
          <p className="command-status" key={row.pluginId + row.providerId} role="alert">
            {row.message}
          </p>
        ))}
        {data &&
          !showManagement &&
          !settings.length &&
          !applications.length &&
          !actions.length &&
          !actionsInDock.length &&
          !hits.length &&
          !failures.length && (
            <p className="command-status" role="status">
              没有找到相关内容
            </p>
          )}
      </CommandDialog>
    </>
  );
}
