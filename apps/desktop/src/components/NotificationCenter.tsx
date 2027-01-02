import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import {
  Bell,
  BellOff,
  CheckCheck,
  CircleCheck,
  CircleAlert,
  CloudDownload,
  Pin,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Button, Modal, Tabs, useReducedUiMotion } from '@islune/ui';
import { call } from '../services/core';
import { useAppStore } from '../stores/app';
import { PanelTour } from '../app/onboarding/PanelTour';
import { UpdateProgress, useSoftwareUpdate } from '../shell/SoftwareUpdate';
import { dissolveNotices, prepareNoticeSlide } from './notification-motion';
import './notification-center.css';

interface Notice {
  id: string;
  title: string;
  body: string;
  source: string;
  createdAt: string;
  read: boolean;
  priority: number;
  type: 0 | 1 | 2;
  kind?: string;
  action?: 'update' | 'check' | 'sync';
  version?: string;
  resourceRef?: { pluginId: string; resourceId: string };
}

import { useNavigation, resourceTarget } from '../plugin-system/registry';

export function NotificationBell({ unread }: { unread: number }) {
  return (
    <span className="notification-bell">
      <Bell size={20} />
      {unread > 0 && <i aria-label={unread + ' 条未读通知'} />}
    </span>
  );
}

export const notificationsQuery = queryOptions({
  queryKey: ['notifications', 'list'],
  queryFn: () => call<Notice[]>('notification_list'),
  networkMode: 'always',
});

function relativeTime(date: string, now: number) {
  const minutes = Math.floor((now - Date.parse(date)) / 60000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + ' 分钟前';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前';
  return Math.floor(minutes / 1440) + ' 天前';
}

type NoticeHost = {
  action: (notice: Notice) => { label: string; run: () => unknown } | undefined;
  error: (message: string) => void;
  progress?: (notice: Notice) => number | null | undefined;
  confirmDelete?: (count: number) => Promise<boolean>;
  openOnTap?: boolean;
};

function useDesktopNoticeHost(): NoticeHost {
  const navigation = useNavigation(true);
  const navigate = useNavigate();
  const update = useSoftwareUpdate();
  function action(n: Notice) {
    const ref = n.resourceRef;
    const route = ref && resourceTarget(navigation, ref);
    if (route && ref?.resourceId)
      return {
        label: '查看' + route.title,
        run: () => navigate(route.url, { state: route.state }),
      };
    if (n.action === 'sync')
      return { label: '查看同步设置', run: () => navigate('/settings?section=sync') };
    if (n.action === 'check') return { label: '重新检查', run: update.check };
    if (n.action === 'update' || n.type === 1) {
      if (!update.status?.update || update.status.update.version !== n.version)
        return { label: '查看软件更新', run: () => navigate('/settings?section=update') };
      if (update.status.ready || update.status.progress != null)
        return { label: '查看更新', run: update.show };
      return { label: '下载安装包', run: () => call('desktop_update_download') };
    }
  }
  return {
    action,
    error: (message) => useAppStore.getState().notify(message, 'error'),
    progress: (n) =>
      n.type === 1 && n.version === update.status?.update?.version ? update.status?.progress : null,
  };
}

function useNoticeActions(host: NoticeHost, close?: () => void) {
  const client = useQueryClient();
  async function change(id?: string) {
    try {
      await call('notification_read', { id: id ?? null });
      await client.invalidateQueries({ queryKey: ['notifications'] });
      return true;
    } catch (error) {
      host.error((error as Error).message);
      return false;
    }
  }
  async function open(n: Notice) {
    const next = host.action(n);
    if (!n.read && !(await change(n.id))) return;
    if (!next) return;
    close?.();
    try {
      await next.run();
    } catch (error) {
      host.error((error as Error).message);
    }
  }
  return { change, action: host.action, open };
}

export function useNotificationDelivery() {
  const client = useQueryClient();
  const host = useDesktopNoticeHost();
  const { open, action } = useNoticeActions(host);
  const snapshot = useQuery({
    queryKey: ['notifications', 'snapshot'],
    enabled: isTauri(),
    networkMode: 'always',
    retry: false,
    refetchInterval: 60000,
    queryFn: async () => {
      const data = await call<{ unread: number; pending: Notice[]; muted: boolean }>(
        'notification_snapshot',
      );
      useAppStore.setState({ notificationsMuted: data?.muted === true });
      for (const n of data?.pending ?? []) {
        const next = action(n);
        useAppStore.getState().showToast({
          id: 'notice:' + n.id,
          message: n.title,
          description: n.body,
          kind: n.kind ?? 'info',
          action: next ? { label: next.label, onPress: () => void open(n) } : undefined,
        });
      }
      return data?.unread ?? 0;
    },
  });
  useEffect(() => {
    if (!isTauri()) return;
    const refresh = () => void client.invalidateQueries({ queryKey: ['notifications'] });
    const listener = listen('notifications-changed', refresh, { target: 'main' });
    void listener.then(refresh).catch(console.error);
    return () => void listener.then((stop) => stop()).catch(console.error);
  }, [client]);
  return snapshot.data ?? 0;
}

export function NotificationCenter({
  open,
  onOpenChange,
  host,
}: {
  host?: NoticeHost;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const close = () => onOpenChange(false);
  return (
    <Modal.Backdrop
      isOpen={open}
      onOpenChange={onOpenChange}
      className="islune-dialog-backdrop"
      isDismissable
    >
      <Modal.Container placement="center" scroll="inside" className="islune-dialog-container">
        <Modal.Dialog className="dialog-content notification-center">
          {host ? <Panel close={close} host={host} /> : <DesktopPanel close={close} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function DesktopPanel({ close }: { close: () => void }) {
  const host = useDesktopNoticeHost();
  return <Panel close={close} host={host} />;
}

function Panel({ close, host }: { close: () => void; host: NoticeHost }) {
  const { change, open, action } = useNoticeActions(host, close);
  const touring = useAppStore((s) => !!s.tour);
  const reduced = useReducedUiMotion();
  const transition = { duration: reduced ? 0.1 : 0.18, ease: [0.23, 1, 0.32, 1] } as const;
  const [filter, setFilter] = useState('全部');
  const [lesson, setLesson] = useState(0);
  const [clearing, setClearing] = useState(false);
  const [markingRead, setMarkingRead] = useState(false);
  const [dissolving, setDissolving] = useState<{
    rows: Notice[];
    heights: Map<string, number>;
  } | null>(null);
  const client = useQueryClient();
  const list = useRef<HTMLDivElement>(null);
  const slide = useRef<ReturnType<typeof prepareNoticeSlide> | undefined>(undefined);
  const stopSlide = useRef<(() => void) | undefined>(undefined);
  const deletion = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!reduced && list.current) stopSlide.current = slide.current?.(list.current);
    slide.current = undefined;
    return () => stopSlide.current?.();
  }, [filter, reduced]);
  useEffect(() => () => deletion.current?.abort(), [reduced]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  const query = useQuery({ ...notificationsQuery, refetchInterval: 60000, retry: false });
  const items = query.data ?? [];
  const unread = items.filter((n) => !n.read).length;
  const counts = { 全部: items.length, 已读: items.length - unread, 未读: unread };
  const visible =
    dissolving?.rows ?? items.filter((n) => filter === '全部' || n.read === (filter === '已读'));

  async function remove(ids: string[]) {
    if (!ids.length || deletion.current) return;
    if (host.confirmDelete && !(await host.confirmDelete(ids.length))) return;
    const controller = new AbortController();
    deletion.current = controller;
    // Keep keyboard focus inside the dialog when the initiating button is removed or disabled.
    const dialog = list.current?.closest('[role="dialog"]');
    dialog
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.focus({ preventScroll: true });
    setClearing(true);
    stopSlide.current?.();
    try {
      await call('notification_delete', ids.length === 1 ? { id: ids[0] } : { ids });
      await client.cancelQueries({ queryKey: notificationsQuery.queryKey });
      const removed = new Set(ids);
      const store = useAppStore.getState();
      for (const toast of store.toasts) {
        if (toast.id.startsWith('notice:') && removed.has(toast.id.slice(7)))
          store.dismissToast(toast.id);
      }
      let particles: Promise<void> | undefined;
      if (!reduced && list.current && !controller.signal.aborted) {
        // Replace the real cards with same-key spacers. Motion can close the gaps
        // after the particles settle without running a second exit on the deleted cards.
        const heights = new Map<string, number>();
        for (const row of list.current.querySelectorAll<HTMLElement>('[data-notice-id]')) {
          const id = row.dataset.noticeId;
          if (id && removed.has(id)) heights.set(id, row.offsetHeight);
        }
        particles = dissolveNotices(list.current, removed, controller.signal).catch(console.warn);
        setDissolving({ rows: visible, heights });
      }
      client.setQueryData(notificationsQuery.queryKey, (previous) =>
        previous?.filter((item) => !removed.has(item.id)),
      );
      void client.invalidateQueries({ queryKey: ['notifications'] });
      await particles;
    } catch (error) {
      host.error((error as Error).message);
    } finally {
      deletion.current = null;
      setDissolving(null);
      setClearing(false);
    }
  }

  return (
    <>
      <Modal.Header className="dialog-header">
        <div className="dialog-heading notice-heading">
          <Modal.Heading>通知中心</Modal.Heading>
          <Button
            variant="outline"
            className="notice-clear"
            aria-label="清空"
            title={'清空' + filter + '通知'}
            disabled={touring || clearing || !visible.length || !!query.error}
            onClick={() => void remove(visible.map((n) => n.id))}
          >
            <Trash2 size={16} />
            <span>清空</span>
          </Button>
          <Button
            variant="outline"
            aria-label="全部标记为已读"
            title="全部标记为已读"
            disabled={touring || clearing || markingRead || !unread}
            onClick={async () => {
              setMarkingRead(true);
              try {
                await change();
              } finally {
                setMarkingRead(false);
              }
            }}
          >
            <CheckCheck size={16} />
            <span>全部标记为已读</span>
          </Button>
          <Button variant="ghost" className="dialog-close" aria-label="关闭" onClick={close}>
            <X size={18} />
          </Button>
        </div>
      </Modal.Header>
      <Tabs
        className="notice-tabs"
        selectedKey={filter}
        onSelectionChange={(key) => {
          const next = String(key);
          if (next === filter) return;
          // Switching tabs can interrupt the visual effect without undoing the deletion.
          deletion.current?.abort();
          setDissolving(null);
          stopSlide.current?.();
          const order = Object.keys(counts);
          if (!reduced && list.current) {
            slide.current = prepareNoticeSlide(
              list.current,
              order.indexOf(next) > order.indexOf(filter) ? 1 : -1,
            );
          }
          setFilter(next);
          if (touring) setLesson(1);
        }}
      >
        <Tabs.ListContainer>
          <Tabs.List aria-label="通知分类">
            {Object.entries(counts).map(([name, count]) => (
              <Tabs.Tab key={name} id={name} aria-label={name}>
                {name}
                <span className="notice-count">{count}</span>
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
        <Tabs.Panel id={filter} className="notice-panel">
          <motion.div
            key={filter}
            ref={list}
            className="notice-list"
            inert={touring || clearing}
            layoutScroll
          >
            <AnimatePresence initial={false} mode="popLayout">
              {query.error ? (
                <div className="notice-empty">
                  {query.error.message}
                  <Button onClick={() => void query.refetch()}>重试</Button>
                </div>
              ) : query.isPending ? (
                <div className="notice-empty">正在读取通知…</div>
              ) : !visible.length ? (
                <motion.div
                  className="notice-empty"
                  key="empty"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={transition}
                >
                  <BellOff size={25} />
                  {filter === '全部' ? '暂无通知' : '没有' + filter + '通知'}
                  <small>仅在本机保留最近 15 天的通知</small>
                </motion.div>
              ) : (
                visible.map((n) => {
                  const height = dissolving?.heights.get(n.id);
                  if (height !== undefined) {
                    return <div key={n.id} aria-hidden="true" style={{ height, flexShrink: 0 }} />;
                  }
                  const progress = host.progress?.(n);
                  const next = action(n);
                  const Icon =
                    n.type === 1
                      ? CloudDownload
                      : n.kind === 'error'
                        ? CircleAlert
                        : n.kind === 'success'
                          ? CircleCheck
                          : Bell;
                  return (
                    <motion.article
                      className="notice-card"
                      key={n.id}
                      layout={reduced ? false : 'position'}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0, pointerEvents: 'none' }}
                      transition={transition}
                      data-notice-id={n.id}
                      data-unread={!n.read}
                      data-kind={n.kind}
                    >
                      <span className="notice-icon" title={n.source}>
                        <Icon size={19} />
                      </span>
                      <div className="notice-copy">
                        <button
                          className="notice-message"
                          type="button"
                          onClick={() => {
                            if (n.resourceRef || (host.openOnTap && next)) void open(n);
                            else if (!n.read) void change(n.id);
                          }}
                        >
                          <strong>
                            {n.priority === 0 && <Pin size={13} aria-label="置顶" />}
                            {n.title}
                          </strong>
                          {n.body && <span>{n.body}</span>}
                        </button>
                        {progress != null && <UpdateProgress value={progress} />}
                        {next && (
                          <Button
                            className="notice-action"
                            variant="outline"
                            onClick={() => void open(n)}
                          >
                            {next.label}
                          </Button>
                        )}
                      </div>
                      <div className="notice-meta">
                        <time title={new Date(n.createdAt).toLocaleString()} dateTime={n.createdAt}>
                          {relativeTime(n.createdAt, now)}
                        </time>
                        <Button
                          variant="ghost"
                          className="notice-remove"
                          aria-label={'删除通知 ' + n.title}
                          onClick={() => void remove([n.id])}
                        >
                          <X size={14} />
                        </Button>
                      </div>
                    </motion.article>
                  );
                })
              )}
            </AnimatePresence>
          </motion.div>
        </Tabs.Panel>
      </Tabs>
      {touring && (
        <PanelTour
          index={lesson}
          onChange={setLesson}
          steps={[
            {
              target: '.notice-tabs [role="tablist"]',
              title: '按状态筛选通知',
              text:
                filter === '未读'
                  ? '点击「全部」回到完整列表。切换分类不会把消息标为已读。'
                  : '点击「未读」查看待处理的提醒。分类旁的数字是通知数量。',
              action: '切换分类',
            },
            {
              target: '.notice-panel',
              title: filter === '全部' ? '查看全部通知' : `查看${filter}通知`,
              text: query.error
                ? '暂时无法加载通知。可以继续练习，稍后再从侧栏打开通知中心。'
                : visible.length
                  ? '点击消息可标为已读或打开相关内容。练习不会更改通知状态。'
                  : '这个分类暂时没有通知。你可以切换分类，查看本机最近 15 天的提醒。',
            },
            {
              target: '.notice-heading .dialog-close',
              title: '返回主窗口',
              text: '「清空」只移除当前分类的通知，标记已读会保留消息。按 Esc 也能关闭。',
              action: '点击关闭',
            },
          ]}
        />
      )}
    </>
  );
}
