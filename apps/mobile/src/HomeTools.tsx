import {
  Button,
  Dialog,
  DialogFooter,
  IconButton,
  Loading,
  QueryError,
  SegmentedControl,
  confirmDialog,
  useReducedUiMotion,
} from '@islune/ui';
import type { PluginContribution } from '@islune/plugin-protocol';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellDot, CheckCheck, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { dissolveNotices } from '../../desktop/src/components/notification-motion';
import { notificationsQuery } from '../../desktop/src/components/NotificationCenter';
import { call, type Notify, type PluginPage, type InstalledPlugin, type OpenResource } from './api';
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
}: HomeActions & { editing?: boolean; compact?: boolean }) {
  const [filter, setFilter] = useState('all');
  const reduced = useReducedUiMotion();
  const noticeList = useRef<HTMLDivElement>(null);
  const deletion = useRef<AbortController | null>(null);
  const [removing, setRemoving] = useState<Set<string>>();
  const [busy, setBusy] = useState(false);
  useEffect(() => () => deletion.current?.abort(), [inbox, reduced]);
  const client = useQueryClient();
  const list = useQuery(notificationsQuery);
  const notices = list.data ?? [];
  const unread = notices.filter((item) => !item.read);
  const selected = filter === 'unread' ? unread : notices;
  async function mark(id?: string) {
    try {
      await call('notification_read', { id: id ?? null });
      await client.invalidateQueries({ queryKey: ['notifications'] });
      return true;
    } catch (error) {
      notify((error as Error).message, 'error');
      return false;
    }
  }
  async function remove(ids: string[]) {
    if (
      deletion.current ||
      !ids.length ||
      !(await confirmDialog({
        title: '删除通知',
        description: '将删除选中的 ' + ids.length + ' 条通知。',
        confirmLabel: '删除',
      }))
    )
      return;
    const controller = new AbortController();
    deletion.current = controller;
    setBusy(true);
    try {
      await call('notification_delete', { ids });
      const removed = new Set(ids);
      if (!reduced && noticeList.current && !controller.signal.aborted) {
        // Keep the rows in place until the visible particles settle.
        const effect = dissolveNotices(noticeList.current, removed, controller.signal);
        setRemoving(removed);
        await effect.catch(() => {});
      }
      client.setQueryData(notificationsQuery.queryKey, (previous) =>
        previous?.filter((item) => !removed.has(item.id)),
      );
      void client.invalidateQueries({ queryKey: ['notifications'] });
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      deletion.current = null;
      setRemoving(undefined);
      setBusy(false);
    }
  }
  return (
    <>
      {(!editing || searchOpen) && (
        <>
          <MobileSearch
            hideTrigger={editing}
            open={searchOpen}
            setOpen={setSearchOpen}
            capture={capture}
            shortcuts={compact ? { inbox: () => setInbox(true), unread: unread.length } : undefined}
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
              aria-label={unread.length ? '通知中心，' + unread.length + ' 条未读' : '通知中心'}
              onClick={() => setInbox(true)}
            >
              {unread.length ? <BellDot size={20} color="var(--accent)" /> : <Bell size={20} />}
            </IconButton>
          )}
        </>
      )}
      <Dialog open={inbox} title="通知中心" onOpenChange={setInbox}>
        <div className="mobile-notice-filter" inert={busy}>
          <SegmentedControl
            label="筛选通知"
            value={filter}
            onValueChange={setFilter}
            options={[
              { value: 'all', label: '全部' },
              { value: 'unread', label: '未读 ' + unread.length },
            ]}
          />
        </div>
        <QueryError error={list.error} retry={list.refetch} />
        {list.isPending ? (
          <Loading />
        ) : !list.isError && !selected.length ? (
          <p className="mobile-secondary">暂无{filter === 'unread' ? '未读' : ''}通知</p>
        ) : null}
        <div className="mobile-results mobile-notices" inert={busy} aria-busy={busy}>
          <div ref={noticeList} className="mobile-notice-list">
            {selected.map((item) => (
              <div
                className="mobile-notice"
                data-notice-id={item.id}
                data-unread={!item.read}
                key={item.id}
                style={removing?.has(item.id) ? { visibility: 'hidden' } : undefined}
              >
                <Button
                  variant="ghost"
                  onClick={async () => {
                    if (!item.read && !(await mark(item.id))) return;
                    if (item.resourceRef) {
                      setInbox(false);
                      openResource(item.resourceRef.pluginId, item.resourceRef.resourceId);
                    } else if (item.action === 'sync') {
                      setInbox(false);
                      openSync();
                    }
                  }}
                >
                  <span className="notice-message">
                    <strong>{item.title}</strong>
                    <span>{item.body}</span>
                    <time>
                      {pages.find((page) => page.pluginId === item.source)?.title ?? item.source} ·{' '}
                      {new Date(item.createdAt).toLocaleString('zh-CN', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                        hour12: false,
                      })}
                    </time>
                  </span>
                </Button>
                <IconButton
                  outlineTone="danger"
                  aria-label={'删除' + item.title}
                  onClick={() => void remove([item.id])}
                >
                  <Trash2 size={17} />
                </IconButton>
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button
            disabled={busy || !selected.length}
            variant="outline"
            outlineTone="danger"
            onClick={() => void remove(selected.map((item) => item.id))}
          >
            清空当前列表
          </Button>
          <Button disabled={busy || !unread.length} onClick={() => void mark()}>
            <CheckCheck size={17} />
            全部已读
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
