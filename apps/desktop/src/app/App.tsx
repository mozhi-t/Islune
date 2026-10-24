import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  CalendarDays,
  ChevronRight,
  Command,
  FileText,
  Home,
  LayoutGrid,
  Lightbulb,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Plus,
  Search,
  Settings,
  Shapes,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import { Button, Dialog, Empty } from '@islune/ui';
import { call, db, settings, type PluginInfo } from '../services/core';
import { useAppStore, type Tab } from '../stores/app';
import { Loading } from '../components/QueryState';
import { CommandPalette, QuickCapture } from '../shell/CommandPalette';
import { flushAll } from '../services/autosave';
import { defaultShortcuts, matchesShortcut } from '../services/shortcuts';
import { PluginWidget } from '../components/DeclarativePlugin';
import { BookmarksSidebar, PageBookmarkToggle } from '../components/Bookmarks';
import { z } from 'zod';

const Dashboard = lazy(() => import('../pages/dashboard/Dashboard'));
const Notes = lazy(() => import('../pages/notes/Notes'));
const Calendar = lazy(() => import('../pages/calendar/Calendar'));
const Ideas = lazy(() => import('../pages/ideas/Ideas'));
const Subscriptions = lazy(() => import('../pages/subscriptions/Subscriptions'));
const Whiteboard = lazy(() => import('../pages/whiteboard/Whiteboard'));
const Plugins = lazy(() => import('../pages/plugins/Plugins'));
const SettingsPage = lazy(() => import('../pages/settings/Settings'));

export const navigation = [
  { path: '/', title: '主页', icon: Home },
  { path: '/notes', title: '笔记', icon: FileText, plugin: 'official.notes' },
  { path: '/calendar', title: '日程与任务', icon: CalendarDays, plugin: 'official.calendar' },
  { path: '/ideas', title: '碎片想法', icon: Lightbulb, plugin: 'official.ideas' },
  { path: '/subscriptions', title: '订阅与开销', icon: Wallet, plugin: 'official.subscriptions' },
  { path: '/whiteboard', title: '白板', icon: Shapes, plugin: 'official.whiteboard' },
  { path: '/plugins', title: '插件管理', icon: LayoutGrid },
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
  render() {
    return this.state.error ? (
      <Empty
        title="页面暂时无法显示"
        description={this.state.error}
        action={<Button onClick={() => this.setState({ error: null })}>重新加载</Button>}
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
  useEffect(() => {
    store.setCapture(true);
    const listener = listen('quick-capture', () => store.setCapture(true));
    return () => {
      void listener.then((fn) => fn());
    };
  }, []);
  useEffect(() => {
    if (!store.captureOpen)
      void import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
        getCurrentWindow().hide(),
      );
  }, [store.captureOpen]);
  return (
    <>
      <QuickCapture />
      <div className="toasts" aria-live="polite">
        {store.toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.message}
          </div>
        ))}
      </div>
    </>
  );
}
function DesktopApp() {
  const store = useAppStore();
  const client = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [ready, setReady] = useState(false);
  const [rightPanel, setRightPanel] = useState(false);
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
  const activePlugin = installed.data?.find((p) => p.id === activePage.plugin);
  const unavailable = Boolean(activePlugin && !activePlugin.enabled);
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
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => {
      document.documentElement.dataset.theme =
        store.theme === 'system' ? (system.matches ? 'dark' : 'light') : store.theme;
    };
    update();
    system.addEventListener('change', update);
    return () => system.removeEventListener('change', update);
  }, [store.theme]);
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
  function toggleSidebar() {
    const collapsed = !store.collapsed;
    store.setCollapsed(collapsed);
    void settings
      .set('ui.preferences', { ...prefs.data, theme: store.theme, collapsed })
      .catch((e) => store.notify(e.message, 'error'));
  }
  return (
    <div className="app">
      <aside className={`sidebar ${store.collapsed ? 'collapsed' : ''}`}>
        <NavLink className="brand" to="/">
          <div className="brand-symbol">✦</div>
          <div className="brand-name">
            Islune<small>星 序 · PERSONAL SPACE</small>
          </div>
        </NavLink>
        <button
          className="topbar-search"
          style={{ margin: '0 5px 12px', minWidth: 0 }}
          onClick={() => store.setCommand(true)}
          aria-label="搜索与命令"
        >
          <Search size={14} />
          {!store.collapsed && (
            <>
              <span>搜索任何内容</span>
              <kbd>⌘ K</kbd>
            </>
          )}
        </button>
        <nav aria-label="主要导航">
          <NavLink className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`} to="/" end>
            <Home size={17} />
            <span>主页</span>
          </NavLink>
          <div className="sidebar-section-label">我的工具</div>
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
                !installed.data?.some((p) => p.id === item.plugin && !p.enabled),
            )
            .map((item) => (
              <NavLink
                key={item.path}
                className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                to={item.path}
                title={item.title}
              >
                <item.icon size={17} />
                <span>{item.title}</span>
              </NavLink>
            ))}
          {contributions.data?.sidebar
            ?.filter((n) => !n.pluginId.startsWith('official.'))
            .map((n) => (
              <button
                className="nav-item"
                style={{ width: '100%', border: 0, background: 'transparent', textAlign: 'left' }}
                key={`${n.pluginId}:${n.id}`}
                onClick={() =>
                  navigate(
                    `/plugin/${encodeURIComponent(n.pluginId)}/${encodeURIComponent(n.pageId)}`,
                  )
                }
              >
                <LayoutGrid size={17} />
                <span>{n.name || n.title || n.id}</span>
              </button>
            ))}
          <BookmarksSidebar />
        </nav>
        <div className="sidebar-bottom">
          {navigation.slice(6).map((item) => (
            <NavLink
              key={item.path}
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
              to={item.path}
              title={item.title}
            >
              <item.icon size={17} />
              <span>{item.title}</span>
            </NavLink>
          ))}
          <div className="sidebar-footer">
            <div className="avatar">
              <Sparkles size={15} />
            </div>
            <div>
              <strong>我的星序</strong>
              <small>本地优先 · 自由连接</small>
            </div>
          </div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <Button variant="ghost" aria-label="折叠侧边栏" onClick={toggleSidebar}>
            {store.collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </Button>
          <div className="topbar-divider" />
          <Button variant="ghost" aria-label="后退" onClick={() => navigate(-1)}>
            <ArrowLeft size={15} />
          </Button>
          <Button variant="ghost" aria-label="前进" onClick={() => navigate(1)}>
            <ArrowRight size={15} />
          </Button>
          <div className="breadcrumb">
            <span>Islune</span>
            <ChevronRight size={12} />
            <strong>{activePage.title}</strong>
          </div>
          <button className="topbar-search" onClick={() => store.setCommand(true)}>
            <Search size={13} />
            <span>搜索与命令</span>
            <kbd>Ctrl K</kbd>
          </button>
          <PageBookmarkToggle title={activePage.title} />
          <Button variant="ghost" aria-label="快速新建" onClick={() => store.setCapture(true)}>
            <Plus size={18} />
          </Button>
          <Button variant="ghost" aria-label="通知中心" onClick={() => setRightPanel((v) => !v)}>
            <Bell size={16} />
          </Button>
          <div className="topbar-divider" />
          <Button variant="ghost" aria-label="右侧面板" onClick={() => setRightPanel((v) => !v)}>
            <PanelRight size={16} />
          </Button>
        </header>
        <div className="tabs" role="tablist">
          {store.tabs.map((tab) => (
            <div className={`tab ${location.pathname === tab.path ? 'selected' : ''}`} key={tab.id}>
              <NavLink to={tab.path} role="tab" aria-selected={location.pathname === tab.path}>
                {tab.title}
              </NavLink>
              <button onClick={() => closeTab(tab.id)} aria-label={`关闭${tab.title}标签`}>
                <X size={11} />
              </button>
            </div>
          ))}
          <Button variant="ghost" aria-label="新建标签" onClick={() => store.setCommand(true)}>
            <Plus size={12} />
          </Button>
        </div>
        {!isTauri() && (
          <div className="app-notice">
            浏览器正在显示界面预览。使用 pnpm dev 启动桌面应用，即可使用真实本地数据。
          </div>
        )}
        <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
          <main className="content">
            <PageBoundary key={location.pathname}>
              {unavailable ? (
                <Empty
                  title="这个插件已停用"
                  description="启用后即可继续访问原有数据。"
                  action={<Button onClick={() => navigate('/plugins')}>管理插件</Button>}
                />
              ) : (
                <Suspense fallback={<Loading />}>
                  <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/notes" element={<Notes />} />
                    <Route path="/calendar" element={<Calendar />} />
                    <Route path="/ideas" element={<Ideas />} />
                    <Route path="/subscriptions" element={<Subscriptions />} />
                    <Route path="/whiteboard" element={<Whiteboard />} />
                    <Route path="/plugins" element={<Plugins />} />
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
          {rightPanel && <NotificationPanel />}
        </div>
      </div>
      <CommandPalette />
      <QuickCapture />
      <Onboarding ready={ready} />
      <div className="toasts" aria-live="polite">
        {store.toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
function NotificationPanel() {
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
    'official.calendar': '/calendar',
    'official.ideas': '/ideas',
    'official.subscriptions': '/subscriptions',
    'official.whiteboard': '/whiteboard',
  };
  return (
    <aside className="right-panel">
      <h2>通知中心</h2>
      {query.error ? (
        <p className="muted">{query.error.message}</p>
      ) : query.data?.length ? (
        query.data.map((n) => (
          <button
            className="record-card"
            key={n.id}
            onClick={async () => {
              try {
                await call('notification_read', { id: n.id });
                await query.refetch();
                const ref = n.resourceRef;
                if (ref && paths[ref.pluginId])
                  navigate(`${paths[ref.pluginId]}?id=${encodeURIComponent(ref.resourceId)}`);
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
          </button>
        ))
      ) : (
        <Empty title="目前没有新通知" description="日程、任务和订阅提醒会在这里汇集。" />
      )}
    </aside>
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
          <div className="onboarding-choices">
            {(['light', 'dark', 'system'] as const).map((t, i) => (
              <button
                key={t}
                className={`theme-option ${store.theme === t ? 'selected' : ''}`}
                onClick={() => store.setTheme(t)}
              >
                {['浅色', '深色', '跟随系统'][i]}
              </button>
            ))}
          </div>
          {navigation.slice(1, 6).map((n) => (
            <label className="setting-row" key={n.path}>
              <span>{n.title}</span>
              <input
                type="checkbox"
                className="toggle"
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
      <div className="form-actions">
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
      </div>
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
    <div className="surface" style={{ padding: 28 }}>
      <h2 style={{ marginBottom: 20 }}>{page.name || page.id}</h2>
      <PluginWidget
        pluginId={pluginId}
        entrypoint={page.entrypoint}
        payload={payload.success ? payload.data : undefined}
      />
    </div>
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
