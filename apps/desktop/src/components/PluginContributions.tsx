import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, LayoutGrid, Settings2 } from 'lucide-react';
import { Button } from '@islune/ui';
import { resolveIcon } from '@islune/ui/icons';
import type { PluginContributions } from '@islune/plugin-protocol';
import { call } from '../services/core';
import './PluginContributions.css';

import { pluginPagePath, useNavigation } from '../plugin-system/registry';
export { pluginPagePath };

function ContributionLinks({
  kind,
  pluginId,
  showHeading = true,
}: {
  kind: 'settings' | 'pages';
  pluginId?: string;
  showHeading?: boolean;
}) {
  const query = useQuery({
    queryKey: ['plugin-contributions'],
    queryFn: () => call<PluginContributions>('plugin_contributions'),
    retry: false,
  });
  const navigation = useNavigation(true);
  const items = (query.data?.[kind] ?? []).filter(
    (item) => !pluginId || pluginId === item.pluginId,
  );
  return (
    <div className="plugin-contribution-links">
      {showHeading && <h3>{kind === 'settings' ? '插件设置' : '插件页面'}</h3>}
      {query.isPending && (
        <p className="muted" role="status">
          正在读取插件入口…
        </p>
      )}
      {query.error && (
        <div role="alert">
          <p className="muted">{query.error.message}</p>
          <Button variant="ghost" onClick={() => void query.refetch()}>
            重试
          </Button>
        </div>
      )}
      {query.isSuccess && !items.length && (
        <p className="muted">
          {kind === 'settings'
            ? '已启用的插件没有提供额外设置。'
            : '已启用的插件没有提供额外页面。'}
        </p>
      )}
      {items.map((item) => {
        const Icon = resolveIcon(item.icon) ?? (kind === 'settings' ? Settings2 : LayoutGrid);
        return (
          <Link
            className="plugin-contribution-link"
            key={`${item.pluginId}:${item.id}`}
            to={
              navigation.find((p) => p.plugin === item.pluginId && p.pageId === item.id)?.path ??
              pluginPagePath(item.pluginId, item.id)
            }
          >
            <Icon size={17} />
            <span>
              <strong>{item.name}</strong>
              <small>{item.description || item.pluginId}</small>
            </span>
            <ChevronRight size={16} />
          </Link>
        );
      })}
    </div>
  );
}

export function PluginSettings({
  pluginId,
  showHeading,
}: {
  pluginId?: string;
  showHeading?: boolean;
}) {
  return <ContributionLinks kind="settings" pluginId={pluginId} showHeading={showHeading} />;
}
export function PluginPages({ pluginId }: { pluginId?: string }) {
  return <ContributionLinks kind="pages" pluginId={pluginId} />;
}
