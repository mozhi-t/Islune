import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import {
  matchPath,
  NavLink,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import {
  Bell,
  ListTodo,
  ChevronRight,
  FileText,
  Home,
  LayoutGrid,
  Lightbulb,
  Lock,
  Search,
  Settings,
  Shapes,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  Button,
  Dialog,
  DialogFooter,
  Empty,
  Switch,
  NavigationItem,
  PageHeader,
  Toast,
  ToastViewport,
} from '@islune/ui';
import { call, db, settings, type PluginInfo } from '../services/core';
import { useAppStore, type Tab } from '../stores/app';
import { Loading } from '../components/QueryState';
import { CommandPalette, QuickCapture } from '../shell/CommandPalette';
import { flushAll } from '../services/autosave';
import {
  privacyPasswordKey,
  usePrivacyPasswordStatus,
  type PrivacyPasswordStatus,
} from '../services/privacy-password';
import { defaultShortcuts, matchesShortcut } from '../services/shortcuts';
import { PluginWidget } from '../components/DeclarativePlugin';
import { BookmarksSidebar } from '../components/Bookmarks';
import { WindowChrome } from '../shell/WindowChrome';
import { z } from 'zod';
import { NotificationToasts } from '../components/NotificationToasts';
import { pluginManagementPath, usePluginChangeEvents } from '../pages/plugins/plugin-management';

const Dashboard = lazy(() => import('../pages/dashboard/Dashboard'));
const Notes = lazy(() => import('../pages/notes/Notes'));
const TaskList = lazy(() => import('../pages/task-list/TaskList'));
const Fragments = lazy(() => import('../pages/fragments/Fragments'));
const Subscriptions = lazy(() => import('../pages/subscriptions/Subscriptions'));
const Whiteboard = lazy(() => import('../pages/whiteboard/Whiteboard'));
const SettingsPage = lazy(() => import('../pages/settings/Settings'));

export const navigation = [
  { path: '/', title: '主页', icon: Home },
  { path: '/notes', title: '笔记', icon: FileText, plugin: 'official.notes' },
  { path: '/task-list', title: '任务清单', icon: ListTodo, plugin: 'official.task-list' },
  { path: '/fragments', title: '碎片笔记', icon: Lightbulb, plugin: 'official.fragments' },
  { path: '/subscriptions', title: '订阅与开销', icon: Wallet, plugin: 'official.subscriptions' },
  { path: '/whiteboard', title: '白板', icon: Shapes, plugin: 'official.whiteboard' },
  { path: '/settings', title: '设置', icon: Settings },
];
class PageBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: Error) {
    return { error: e.message };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Page render failed', error, info.componentStack);
  }
  async retry() {
    const moduleLoadError =
      /dynamically imported module|importing a module script|unable to preload css/i;
    if (!moduleLoadError.test(this.state.error ?? '')) {
      this.setState({ error: null });
      return;
    }
    try {
      await flushAll();
      window.location.reload();
    } catch (error) {
      useAppStore.getState().notify((error as Error).message, 'error');
    }
  }
  render() {
    return this.state.error ? (
      <Empty
        title="页面暂时无法显示"
        description={this.state.error}
        action={<Button onClick={() => void this.retry()}>重新加载</Button>}
      />
    ) : (
      this.props.children
    );
  }
}
interface Preferences {
  theme: 'light' | 'dark' | 'system';
  collapsed: boolean;
  reduceMotion?: boolean;
  reduceTransparency?: boolean;
  highContrast?: boolean;
  hiddenNavigation?: string[];
  navigationOrder?: string[];
}
interface Contributions {
  sidebar?: { id: string; pageId: string; pluginId: string; name?: string; title?: string }[];
  pages?: { id: string; pluginId: string; name?: string; title?: string; entrypoint?: string }[];
  settings?: { id: string; pluginId: string; name?: string; entrypoint: string }[];
}

export function App() {
  return (window as Window & { __ISLUNE_CAPTURE__?: boolean }).__ISLUNE_CAPTURE__ ? (
    <CaptureWindow />
  ) : (
    <DesktopApp />
  );
}
function CaptureWindow() {
  const store = useAppStore();
  const opened = useRef(false);
  useEffect(() => {
    store.setCapture(true);
    const listener = listen('quick-capture', () => store.setCapture(true));
    return () => {
      void listener.then((fn) => fn());
    };
  }, []);
  useEffect(() => {
    if (store.captureOpen) {
      opened.current = true;
    } else if (opened.current) {
      void import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
        getCurrentWindow().hide(),
      );
    }
  }, [store.captureOpen]);
  return (
    <>
      <QuickCapture />
      <ToastViewport aria-live="polite">
        {store.toasts.map((t) => (
          <Toast
            key={t.id}
            kind={t.kind}
            duration={t.duration}
            action={t.action}
            onClose={() => store.dismissToast(t.id)}
          >
            {t.message}
          </Toast>
        ))}
      </ToastViewport>
    </>
  );
}
function DesktopApp() {
  usePluginChangeEvents();
  const store = useAppStore();
  const client = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [ready, setReady] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const privacyPassword = usePrivacyPasswordStatus();
  const locking = useRef(false);
  const prefs = useQuery({
    queryKey: ['preferences'],
    queryFn: () => settings.get<Preferences>('ui.preferences'),
  });
  const installed = useQuery({
    queryKey: ['plugins'],
    queryFn: () => call<PluginInfo[]>('plugin_list'),
  });
  const shortcuts = useQuery({
    queryKey: ['shortcuts'],
    queryFn: () => settings.get<Record<string, string>>('ui.shortcuts'),
  });
  const contributions = useQuery({
    queryKey: ['plugin-contributions'],
    queryFn: () => call<Contributions>('plugin_contributions'),
  });
  const activePage = navigation.find((p) => p.path === location.pathname) ?? navigation[0];
  const isPluginPage =
    navigation.some(({ path, plugin }) => plugin && matchPath(path, location.pathname)) ||
    Boolean(matchPath('/plugin/:pluginId/:pageId', location.pathname));
  const activePlugin = installed.data?.find((p) => p.id === activePage.plugin);
  const unavailable = Boolean(activePage.plugin && installed.isSuccess && !activePlugin?.enabled);
  useEffect(() => {
    if (prefs.isSuccess && !ready) {
      if (prefs.data) {
        store.setTheme(prefs.data.theme);
        store.setCollapsed(prefs.data.collapsed);
      }
      setReady(true);
    }
  }, [prefs.isSuccess, prefs.data, ready]);
  useEffect(() => {
    if (!isTauri()) return;
    void settings
      .get<{ restoreSession?: boolean }>('general.preferences')
      .then((general) => {
        if (general?.restoreSession === false) return;
        return settings.get<Tab[]>('ui.session').then((tabs) => {
          if (Array.isArray(tabs) && tabs.length)
            store.setTabs(
              tabs.filter((t) => navigation.some((n) => n.path === t.path.split('?')[0])),
            );
        });
      })
      .catch(() => {});
    const unlisten = listen('quick-capture', () => useAppStore.getState().setCapture(true));
    const exit = listen('request-exit', () => {
      void flushAll()
        .then(() => call('application_exit'))
        .catch((e) => store.notify(`未退出：${e.message}`, 'error'));
    });
    const changed = listen('data-changed', () => {
      void client.invalidateQueries({ queryKey: ['records'] });
      void client.invalidateQueries({ queryKey: ['plugin-widget'] });
      void client.invalidateQueries({ queryKey: ['notifications'] });
    });
    return () => {
      void unlisten.then((fn) => fn());
      void exit.then((fn) => fn());
      void changed.then((fn) => fn());
    };
  }, []);
  useEffect(() => {
    store.openTab(location.pathname, activePage.title);
  }, [location.pathname]);
  useEffect(() => {
    if (ready)
      void settings.set('ui.session', store.tabs).catch((e) => store.notify(e.message, 'error'));
  }, [store.tabs, ready]);
  useEffect(() => {
    document.documentElement.dataset.theme = 'light';
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle('reduce-motion', !!prefs.data?.reduceMotion);
    document.documentElement.classList.toggle(
      'reduce-transparency',
      !!prefs.data?.reduceTransparency,
    );
    document.documentElement.classList.toggle('high-contrast', !!prefs.data?.highContrast);
  }, [prefs.data]);
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (document.querySelector('[data-backup-restore]')) return;
      const bindings = { ...defaultShortcuts, ...shortcuts.data };
      const match = (id: string) => matchesShortcut(e, bindings[id]);
      if (match('search')) {
        e.preventDefault();
        store.setCommand(!useAppStore.getState().commandOpen);
      }
      if (match('new') || match('capture')) {
        e.preventDefault();
        store.setCapture(true);
      }
      if (match('settings')) {
        e.preventDefault();
        navigate('/settings');
      }
      if (match('close')) {
        e.preventDefault();
        closeTab(location.pathname);
      }
      if (match('restore')) {
        e.preventDefault();
        const tab = store.restoreTab();
        if (tab) navigate(tab.path);
      }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [location.pathname, shortcuts.data]);
  function closeTab(id: string) {
    const index = store.tabs.findIndex((t) => t.id === id);
    const remaining = store.tabs.filter((t) => t.id !== id);
    store.closeTab(id);
    if (id === location.pathname) navigate(remaining[Math.max(0, index - 1)]?.path || '/');
  }
  async function lockWorkspace() {
    if (locking.current) return;
    locking.current = true;
    try {
      await flushAll().catch(console.error);
      const status = await call<PrivacyPasswordStatus>('privacy_password_lock');
      client.setQueryData(privacyPasswordKey, status);
    } catch (error) {
      store.notify((error as Error).message, 'error');
    } finally {
      locking.current = false;
    }
  }
  return (
    <div className="app" data-plugin-page={isPluginPage ? '' : undefined}>
      <WindowChrome />
      <aside className="sidebar" aria-label="应用侧栏">
        <nav aria-label="主要导航">
          <NavigationItem asChild title="主页" aria-label="主页">
            <NavLink to="/" end>
              <Home size={20} />
            </NavLink>
          </NavigationItem>
          {navigation
            .slice(1, 6)
            .sort(
              (a, b) =>
                (prefs.data?.navigationOrder?.indexOf(a.path) ?? navigation.indexOf(a)) -
                (prefs.data?.navigationOrder?.indexOf(b.path) ?? navigation.indexOf(b)),
            )
            .filter(
              (item) =>
                !prefs.data?.hiddenNavigation?.includes(item.path) &&
                (!installed.isSuccess ||
                  installed.data.some((p) => p.id === item.plugin && p.enabled)),
            )
            .map((item) => (
              <NavigationItem key={item.path} asChild title={item.title} aria-label={item.title}>
                <NavLink to={item.path}>
                  <item.icon size={20} />
                </NavLink>
              </NavigationItem>
            ))}
          {contributions.data?.sidebar
            ?.filter((n) => !n.pluginId.startsWith('official.'))
            .map((n) => (
              <NavigationItem
                asChild
                key={`${n.pluginId}:${n.id}`}
                title={n.name || n.title || n.id}
                aria-label={n.name || n.title || n.id}
              >
                <NavLink
                  to={`/plugin/${encodeURIComponent(n.pluginId)}/${encodeURIComponent(n.pageId)}`}
                >
                  <LayoutGrid size={20} />
                </NavLink>
              </NavigationItem>
            ))}
        </nav>
        <div className="rail-divider" />
        <BookmarksSidebar title={activePage.title} />
        <div className="sidebar-bottom">
          {privacyPassword.data?.enabled && (
            <NavigationItem
              className="rail-button"
              aria-label="锁定软件"
              title="锁定软件"
              onClick={() => void lockWorkspace()}
            >
              <Lock size={20} />
            </NavigationItem>
          )}
          <NavigationItem
            className="rail-button"
            aria-label="搜索与命令"
            title="搜索与命令 · Ctrl K"
            onClick={() => store.setCommand(true)}
          >
            <Search size={20} />
          </NavigationItem>
          <NavigationItem
            className="rail-button"
            aria-label="通知中心"
            title="通知中心"
            onClick={() => setNotificationsOpen(true)}
          >
            <Bell size={20} />
          </NavigationItem>
          <div className="rail-divider" />
          {navigation.slice(6).map((item) => (
            <NavigationItem key={item.path} asChild title={item.title} aria-label={item.title}>
              <NavLink to={item.path}>
                <item.icon size={20} />
              </NavLink>
            </NavigationItem>
          ))}
        </div>
      </aside>
      <div className="main">
        {!isTauri() && (
          <div className="app-notice">
            浏览器正在显示界面预览。使用 pnpm dev 启动桌面应用，即可使用真实本地数据。
          </div>
        )}
        <main className="content">
          <PageBoundary key={location.pathname}>
            {unavailable ? (
              <Empty
                title="这个插件不可用"
                description="安装并启用后即可继续访问原有数据。"
                action={<Button onClick={() => navigate(pluginManagementPath)}>管理插件</Button>}
              />
            ) : (
              <Suspense fallback={<Loading />}>
                <Routes>
                  <Route path="/" element={<Dashboard />} />
                  <Route path="/notes" element={<Notes />} />
                  <Route path="/task-list" element={<TaskList />} />
                  <Route
                    path="/calendar"
                    element={
                      <Navigate to={`/task-list${location.search}${location.hash}`} replace />
                    }
                  />
                  <Route path="/fragments" element={<Fragments />} />
                  <Route
                    path="/ideas"
                    element={<Navigate to={`/fragments${location.search}`} replace />}
                  />
                  <Route path="/subscriptions" element={<Subscriptions />} />
                  <Route path="/whiteboard" element={<Whiteboard />} />
                  <Route path="/plugins" element={<Navigate to={pluginManagementPath} replace />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="/plugin/:pluginId/:pageId" element={<PluginPage />} />
                  <Route
                    path="*"
                    element={
                      <Empty
                        title="页面不存在"
                        action={<Button onClick={() => navigate('/')}>返回主页</Button>}
                      />
                    }
                  />
                </Routes>
              </Suspense>
            )}
          </PageBoundary>
        </main>
      </div>
      <Dialog
        open={notificationsOpen}
        onOpenChange={setNotificationsOpen}
        title="通知中心"
        description="日程、任务和订阅的相关提醒。"
      >
        {notificationsOpen && <NotificationPanel close={() => setNotificationsOpen(false)} />}
      </Dialog>
      <CommandPalette />
      <QuickCapture />
      <Onboarding ready={ready} />
      <NotificationToasts />
      <div className="toasts" aria-live="polite">
        {store.toasts.map((t) => (
          <Toast
            key={t.id}
            kind={t.kind}
            duration={t.duration}
            action={t.action}
            onClose={() => store.dismissToast(t.id)}
          >
            {t.message}
          </Toast>
        ))}
      </div>
    </div>
  );
}
function NotificationPanel({ close }: { close: () => void }) {
  const navigate = useNavigate();
  const notify = useAppStore((s) => s.notify);
  const query = useQuery({
    queryKey: ['notifications'],
    queryFn: () =>
      call<
        {
          id: string;
          title: string;
          body: string;
          readAt?: string;
          resourceRef?: { pluginId: string; resourceType: string; resourceId: string };
        }[]
      >('notification_list'),
    refetchInterval: 30000,
  });
  const paths: Record<string, string> = {
    'official.notes': '/notes',
    'official.task-list': '/task-list',
    'official.fragments': '/fragments',
    'official.subscriptions': '/subscriptions',
    'official.whiteboard': '/whiteboard',
  };
  return (
    <div className="notification-list">
      {query.error ? (
        <p className="muted">{query.error.message}</p>
      ) : query.data?.length ? (
        query.data.map((n) => (
          <div className="notification-row" key={n.id}>
            <Button
              variant="ghost"
              className="record-card"
              onClick={async () => {
                try {
                  await call('notification_read', { id: n.id });
                  await query.refetch();
                  const ref = n.resourceRef;
                  if (ref && paths[ref.pluginId]) {
                    navigate(`${paths[ref.pluginId]}?id=${encodeURIComponent(ref.resourceId)}`);
                    close();
                  }
                } catch (e) {
                  notify((e as Error).message, 'error');
                }
              }}
            >
              <strong>
                {!n.readAt && '• '}
                {n.title}
              </strong>
              <p>{n.body}</p>
            </Button>
            <Button
              variant="ghost"
              aria-label="删除通知"
              onClick={async () => {
                try {
                  await call('notification_delete', { id: n.id });
                  useAppStore.getState().dismissToast(`notice:${n.id}`);
                  await query.refetch();
                } catch (e) {
                  notify((e as Error).message, 'error');
                }
              }}
            >
              <Trash2 size={14} />
            </Button>
          </div>
        ))
      ) : (
        <Empty title="目前没有新通知" description="日程、任务和订阅提醒会在这里汇集。" />
      )}
    </div>
  );
}
function Onboarding({ ready }: { ready: boolean }) {
  const store = useAppStore();
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ['onboarding'],
    queryFn: () => settings.get<boolean>('onboarding.completed'),
  });
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [disabled, setDisabled] = useState<string[]>([]);
  const open = ready && query.isSuccess && !query.data;
  async function finish(sync = false) {
    setBusy(true);
    try {
      for (const id of disabled) await call('plugin_enable', { id, enabled: false });
      await settings.set('ui.preferences', { theme: store.theme, collapsed: store.collapsed });
      await settings.set('onboarding.completed', true);
      await query.refetch();
      if (sync) navigate('/settings?section=sync');
    } catch (e) {
      store.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={() => {}}
      title={
        step === 0 ? '欢迎来到 Islune - 星序' : step === 1 ? '让星序适合你' : '你的数据，由你掌握'
      }
      description={
        step === 0
          ? '把笔记、日程、灵感与生活安排，放在触手可及的地方。'
          : step === 1
            ? '选择外观与需要启用的工具，之后可随时调整。'
            : '所有内容先保存在本机。你可以随时配置加密备份与多设备同步。'
      }
    >
      {step === 0 ? (
        <div className="welcome-banner">
          <div>
            <h2>从今天，理清每一条思绪。</h2>
            <p>本地优先 · 自由组合 · 安静专注</p>
          </div>
        </div>
      ) : step === 1 ? (
        <>
          <p className="muted">纯白界面 · 选择常用工具</p>
          {navigation.slice(1, 6).map((n) => (
            <label className="setting-row" key={n.path}>
              <span>{n.title}</span>
              <Switch
                checked={!disabled.includes(n.plugin!)}
                onChange={(e) =>
                  setDisabled((v) =>
                    e.target.checked ? v.filter((id) => id !== n.plugin) : [...v, n.plugin!],
                  )
                }
              />
            </label>
          ))}
        </>
      ) : (
        <p className="muted">
          同步为可选功能，跳过也能完整使用本地功能。启用时会设置恢复口令并生成恢复密钥。
        </p>
      )}
      <DialogFooter>
        {step > 0 && <Button onClick={() => setStep((v) => v - 1)}>上一步</Button>}
        {step < 2 ? (
          <Button variant="primary" onClick={() => setStep((v) => v + 1)}>
            继续
            <ChevronRight size={14} />
          </Button>
        ) : (
          <>
            <Button busy={busy} onClick={() => finish(true)}>
              配置同步
            </Button>
            <Button variant="primary" busy={busy} onClick={() => finish()}>
              进入主页
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}

function PluginPage() {
  const { pluginId = '', pageId = '' } = useParams();
  const notify = useAppStore((s) => s.notify);
  const location = useLocation();
  const payload = z.json().safeParse(location.state?.pluginPayload);
  const registry = useQuery({
    queryKey: ['plugin-contributions'],
    queryFn: () => call<Contributions>('plugin_contributions'),
  });
  const page = [...(registry.data?.pages || []), ...(registry.data?.settings || [])].find(
    (p) => p.pluginId === pluginId && p.id === pageId,
  );
  if (!page)
    return <Empty title="插件页面不可用" description="插件可能已停用、卸载或尚未注册此页面。" />;
  return page.entrypoint ? (
    <>
      <PageHeader title={page.name || page.id} />
      <div className="surface" style={{ padding: 28 }}>
        <PluginWidget
          pluginId={pluginId}
          entrypoint={page.entrypoint}
          payload={payload.success ? payload.data : undefined}
        />
      </div>
    </>
  ) : (
    <Empty
      title={page.name || page.id}
      description="此插件页面在独立的隔离窗口中运行。"
      action={
        <Button
          onClick={() =>
            call('plugin_open_page', { id: pluginId }).catch((e) => notify(e.message, 'error'))
          }
        >
          打开插件窗口
        </Button>
      }
    />
  );
}
