import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { Home, Settings, LayoutGrid, resolveIcon, type LucideIcon } from '@islune/ui/icons';
import { call, type PluginInfo } from '../services/core';

type Page = { id: string; name?: string; icon?: string; path?: string; entrypoint?: string };
type Contributions = {
  pages?: Page[];
  sidebar?: { pageId: string; name?: string; icon?: string }[];
};
export type RegisteredIcons = {
  pages?: { pluginId: string; id: string; icon?: string }[];
  sidebar?: { pluginId: string; pageId: string; icon?: string }[];
};

// The active registry reflects the files loaded at startup. The installed
// manifest may still describe a previous build of the same plugin.
function pageIcons(
  pluginId: string | undefined,
  pageId: string | undefined,
  active?: RegisteredIcons,
) {
  if (!pluginId || !pageId || !active) return {};
  const page = active.pages?.find((p) => p.pluginId === pluginId && p.id === pageId);
  const tab = active.sidebar?.find((t) => t.pluginId === pluginId && t.pageId === pageId);
  return { page: resolveIcon(page?.icon), tab: resolveIcon(tab?.icon) };
}

export function useRegisteredIcons() {
  return useQuery({
    queryKey: ['plugin-contributions'],
    queryFn: () => call<RegisteredIcons>('plugin_contributions'),
    enabled: isTauri(),
    refetchOnMount: false,
    networkMode: 'always',
  }).data;
}

export function pluginIcon(
  plugin?: { id?: string; manifest?: unknown; contributes?: unknown },
  active?: RegisteredIcons,
) {
  const contributions = ((plugin?.manifest as PluginInfo['manifest'])?.contributes ??
    plugin?.contributes) as Contributions | undefined;
  const page = contributions?.pages?.[0];
  const tab = contributions?.sidebar?.find((item) => !page || item.pageId === page.id);
  const icons = pageIcons(plugin?.id, page?.id ?? tab?.pageId, active);
  return icons.page ?? icons.tab ?? resolveIcon(page?.icon) ?? resolveIcon(tab?.icon) ?? LayoutGrid;
}
export function embeddedEntry(plugin?: PluginInfo) {
  const entry = plugin?.manifest?.entrypoints as { ui?: string; surface?: string } | undefined;
  return entry?.surface === 'embedded' &&
    typeof entry.ui === 'string' &&
    /^ui\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.html$/.test(entry.ui)
    ? entry.ui
    : undefined;
}
export const pluginPagePath = (pluginId: string, pageId: string) =>
  '/plugin/' + encodeURIComponent(pluginId) + '/' + encodeURIComponent(pageId);
export type Destination = {
  path: string;
  title: string;
  icon: LucideIcon;
  plugin?: string;
  pageId?: string;
  embedded?: boolean;
};
export function destinations(
  plugins: PluginInfo[],
  includeContributedPages = false,
  active?: RegisteredIcons,
): Destination[] {
  const reserved = new Set(['/settings', '/plugins', '/plugin']);
  const tools: Destination[] = [];
  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    const contributions = plugin.manifest?.contributes as Contributions | undefined;
    const pages = contributions?.pages ?? [];
    const entry = embeddedEntry(plugin);
    const sidebar = contributions?.sidebar ?? [];
    for (const page of pages) {
      const tab = sidebar.find((item) => item.pageId === page.id);
      if (!page.id || (!includeContributedPages && !tab && !entry)) continue;
      const embedded = !!entry && !page.entrypoint && (!page.path || page.path === entry);
      const shortPath = '/' + page.id;
      const path =
        embedded && /^\/[a-z0-9_-]+$/.test(shortPath) && !reserved.has(shortPath)
          ? shortPath
          : pluginPagePath(plugin.id, page.id);
      reserved.add(path);
      const icons = pageIcons(plugin.id, page.id, active);
      tools.push({
        path,
        title: tab?.name || page.name || plugin.name,
        icon:
          icons.tab ?? icons.page ?? resolveIcon(tab?.icon) ?? resolveIcon(page.icon) ?? LayoutGrid,
        plugin: plugin.id,
        pageId: page.id,
        embedded,
      });
    }
  }
  return [
    { path: '/', title: '主页', icon: Home },
    ...tools,
    { path: '/settings', title: '设置', icon: Settings },
  ];
}
// Deep links from earlier installations use the fully qualified plugin route.
export function embeddedRedirect(routes: Destination[], pathname: string) {
  if (!pathname.startsWith('/plugin/')) return;
  return routes.find(
    (page) =>
      page.embedded &&
      page.plugin &&
      page.pageId &&
      page.path !== pathname &&
      pluginPagePath(page.plugin, page.pageId) === pathname,
  )?.path;
}

export function useNavigation(includeContributedPages = false) {
  const active = useRegisteredIcons();
  const { data } = useQuery({
    queryKey: ['plugins'],
    queryFn: () => call<PluginInfo[]>('plugin_list'),
    enabled: isTauri(),
    staleTime: 30000,
  });
  return useMemo(
    () => destinations(data ?? [], includeContributedPages, active),
    [data, includeContributedPages, active],
  );
}

export function resourceTarget(
  routes: Destination[],
  ref: { pluginId: string; resourceId: string },
) {
  const page = routes.find((p) => p.plugin === ref.pluginId);
  if (!page || !ref.resourceId) return;
  return {
    title: page.title,
    url: page.path + '?id=' + encodeURIComponent(ref.resourceId),
    state: { pluginPayload: { resourceId: ref.resourceId } },
  };
}
