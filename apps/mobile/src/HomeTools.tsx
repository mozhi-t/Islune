import { IconButton, confirmDialog } from '@islune/ui';
import type { PluginContribution } from '@islune/plugin-protocol';
import { useQuery } from '@tanstack/react-query';
import {
  NotificationBell,
  NotificationCenter,
  notificationsQuery,
} from '../../desktop/src/components/NotificationCenter';
import type { Notify, PluginPage, InstalledPlugin, OpenResource } from './api';
import { MobileSearch } from './MobileSearch';

export type HomeActions = {
  openResource: OpenResource;
  openConfiguration: (plugin: InstalledPlugin) => void;
  capture: () => void;
  manage: () => void;
  plugins: InstalledPlugin[];
  commands: PluginContribution[];
  notify: Notify;
  searchOpen: boolean;
  setSearchOpen: (value: boolean) => void;
  inbox: boolean;
  setInbox: (open: boolean) => void;
  pages: PluginPage[];
  openSync: () => void;
  openUpdates: () => void;
};

export function HomeTools({
  openResource,
  openConfiguration,
  capture,
  plugins,
  commands,
  manage,
  notify,
  editing = false,
  compact = false,
  searchOpen,
  setSearchOpen,
  inbox,
  setInbox,
  pages,
  openSync,
  openUpdates,
}: HomeActions & { editing?: boolean; compact?: boolean }) {
  const list = useQuery(notificationsQuery);
  const unread = list.data?.filter((item) => !item.read).length ?? 0;
  return (
    <>
      {(!editing || searchOpen) && (
        <>
          <MobileSearch
            hideTrigger={editing}
            open={searchOpen}
            setOpen={setSearchOpen}
            capture={capture}
            shortcuts={compact ? { inbox: () => setInbox(true), unread } : undefined}
            pages={pages}
            plugins={plugins}
            commands={commands}
            openResource={openResource}
            openConfiguration={openConfiguration}
            notify={notify}
            manage={manage}
          />
          {!compact && !editing && (
            <IconButton
              aria-label={unread ? '通知中心，' + unread + ' 条未读' : '通知中心'}
              onClick={() => setInbox(true)}
            >
              <NotificationBell unread={unread} />
            </IconButton>
          )}
        </>
      )}
      <NotificationCenter
        open={inbox}
        onOpenChange={setInbox}
        host={{
          openOnTap: true,
          error: (message) => notify(message, 'error'),
          confirmDelete: (count) =>
            confirmDialog({
              title: '删除通知',
              description: '将删除选中的 ' + count + ' 条通知。',
              confirmLabel: '删除',
              variant: 'danger',
            }),
          action: (item) => {
            const ref = item.resourceRef;
            if (ref) {
              const page = pages.find((entry) => entry.pluginId === ref.pluginId);
              return {
                label: '查看' + (page?.title ?? '相关内容'),
                run: () => openResource(ref.pluginId, ref.resourceId),
              };
            }
            if (item.action === 'sync') return { label: '查看同步设置', run: openSync };
            if (item.action === 'check' || item.action === 'update' || item.type === 1)
              return { label: '查看软件更新', run: openUpdates };
          },
        }}
      />
    </>
  );
}
