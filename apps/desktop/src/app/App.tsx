import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type PointerEvent,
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
  type Location,
} from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import { Bell, ChevronRight, Home, LayoutGrid, Lock, Search } from 'lucide-react';
import { resolveIcon } from '@islune/ui/icons';
import {
  Button,
  Dialog,
  DialogFooter,
  Empty,
  Switch,
  NavigationItem,
  PageHeader,
  PageLoading,
  Toast,
  ToastViewport,
} from '@islune/ui';
import { IncomingClone } from '../components/sync-clone/SyncClone';
import { call, settings, type PluginInfo } from '../services/core';
import {
  NotificationCenter,
  notificationsQuery,
  useNotificationDelivery,
} from '../components/NotificationCenter';
import { useAppStore } from '../stores/app';
import { PluginDataPrompts } from '../plugin-system/PluginData';
import { CommandPalette, QuickCapture } from '../shell/CommandPalette';
import { flushAll } from '../services/autosave';
import { useGeneralPreferences } from '../services/general-preferences';
import {
  privacyPasswordKey,
  usePrivacyPasswordStatus,
  type PrivacyPasswordStatus,
} from '../services/privacy-password';
import {
  captureShortcutValue,
  formatShortcut,
  matchesShortcut,
  shortcutsQueryKey,
  shortcutValue,
  type ShortcutId,
  type StoredShortcuts,
} from '../services/shortcuts';
import { PluginWidget } from '../components/DeclarativePlugin';
import { pluginPagePath } from '../components/PluginContributions';
import { WindowChrome } from '../shell/WindowChrome';
import { useDesktopPreferences } from '../shell/appearance';
import { useStartupPage } from '../shell/useStartupPage';
import { z } from 'zod';
import {
  pluginManagementPath,
  pluginOptionsQuery,
  usePluginChangeEvents,
} from '../pages/plugins/plugin-management';
import { CatalogPluginUpdateController } from '../pages/plugins/CatalogPluginUpdates';
import { PluginSurface } from '../plugin-system/PluginSurface';
import { embeddedEntry, embeddedRedirect } from '../plugin-system/registry';
import { usePluginPreloads } from '../pages/plugins/usePluginPreloads';
import { createPluginStartupData } from '../pages/plugins/plugin-startup-data';
import { maxPluginPages, useRetainedPluginPages } from '../pages/plugins/useRetainedPluginPages';

const Dashboard = lazy(() => import('../pages/dashboard/Dashboard'));
const SettingsPage = lazy(() => import('../pages/settings/Settings'));

import { destinations, useNavigation, resourceTarget } from '../plugin-system/registry';
function StartupRouteReady({ onReady }: { onReady?: () => void }) {
  useEffect(() => onReady?.(), [onReady]);
  return null;
}

class PageBoundary extends Component<
  { children: ReactNode; onStartupReady?: () => void; onPreloadError?: () => void },
  { error: string | null }
> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: Error) {
    return { error: e.message };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    if (this.props.onPreloadError) {
      this.props.onPreloadError();
      return;
    }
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
    if (this.state.error && this.props.onPreloadError) return null;
    return this.state.error ? (
      <>
        <Empty
          title="页面暂时无法显示"
          description={this.state.error}
          action={<Button onClick={() => void this.retry()}>重新加载</Button>}
        />
        <StartupRouteReady onReady={this.props.onStartupReady} />
      </>
    ) : (
      this.props.children
    );
  }
}
interface Contributions {
  sidebar?: {
    id: string;
    pageId: string;
    pluginId: string;
    name?: string;
    title?: string;
    icon?: string;
  }[];
  pages?: {
    id: string;
    pluginId: string;
    name?: string;
    title?: string;
    entrypoint?: string;
    icon?: string;
  }[];
  settings?: { id: string; pluginId: string; name?: string; entrypoint: string }[];
}

function locationUrl({ pathname, search, hash }: Location) {
  return pathname + search + hash;
}

export function App({ onStartupReady }: { onStartupReady?: () => void }) {
  return (window as Window & { __ISLUNE_CAPTURE__?: boolean }).__ISLUNE_CAPTURE__ ? (
    <CaptureWindow />
  ) : (
    <DesktopApp onStartupReady={onStartupReady} />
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
            description={t.description}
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
function DesktopApp({ onStartupReady }: { onStartupReady?: () => void }) {
  usePluginChangeEvents();
  const store = useAppStore();
  const client = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (!isTauri()) return;
    const listener = listen<{ pluginId: string; resourceId: string }>(
      'notification-open-resource',
      ({ payload }) => {
        const page = resourceTarget(
          destinations(client.getQueryData<PluginInfo[]>(['plugins']) ?? [], true),
          payload,
        );
        if (page) navigate(page.url, { state: page.state });
      },
      { target: 'main' },
    );
    return () => {
      void listener.then((unlisten) => unlisten()).catch(console.error);
    };
  }, [client, navigate]);
  const [ready, setReady] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const openNotifications = useCallback(() => setNotificationsOpen(true), []);
  const unread = useNotificationDelivery();
  const privacyPassword = usePrivacyPasswordStatus();
  const locking = useRef(false);
  const prefs = useDesktopPreferences();
  const general = useGeneralPreferences();
  const installed = useQuery({
    queryKey: ['plugins'],
    queryFn: () => call<PluginInfo[]>('plugin_list'),
    networkMode: 'always',
    enabled: isTauri(),
  });
  const contributions = useQuery({
    queryKey: ['plugin-contributions'],
    queryFn: () => call<Contributions>('plugin_contributions'),
    networkMode: 'always',
  });
  const navigation = useMemo(
    () => destinations(installed.data ?? [], false, contributions.data),
    [installed.data, contributions.data],
  );
  const removeHome = prefs.data?.removeHome === true;
  const visibleTools = useMemo(
    () =>
      navigation
        .slice(1, -1)
        .sort(
          (a, b) =>
            (prefs.data?.navigationOrder?.indexOf(a.path) ?? navigation.indexOf(a)) -
            (prefs.data?.navigationOrder?.indexOf(b.path) ?? navigation.indexOf(b)),
        )
        .filter(
          (item) =>
            !prefs.data?.hiddenNavigation?.includes(item.path) &&
            (!installed.isSuccess || installed.data.some((p) => p.id === item.plugin && p.enabled)),
        ),
    [
      navigation,
      prefs.data?.navigationOrder,
      prefs.data?.hiddenNavigation,
      installed.isSuccess,
      installed.data,
    ],
  );
  const homeFallback = visibleTools[0]?.path ?? '/settings';
  const startupReady = useStartupPage(navigation, installed);
  const shortcuts = useQuery({
    queryKey: shortcutsQueryKey,
    queryFn: () => settings.get<StoredShortcuts>('ui.shortcuts'),
  });
  const sidebarNav = useRef<HTMLElement | null>(null);
  const sidebarPositions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const nav = sidebarNav.current;
    if (!nav) return;
    const nodes = Array.from(nav.querySelectorAll<HTMLElement>('[data-nav-key]'));
    const previous = sidebarPositions.current;
    const next = new Map<string, number>();
    const animate =
      !prefs.data?.reduceMotion && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const node of nodes) {
      const key = node.dataset.navKey!;
      const top = node.getBoundingClientRect().top;
      next.set(key, top);
      const before = previous.get(key);
      if (!animate || before === undefined) continue;
      const delta = before - top;
      if (Math.abs(delta) < 0.5) continue;
      for (const animation of node.getAnimations()) {
        if (animation.id === 'sidebar-reflow') animation.cancel();
      }
      node.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
        duration: 220,
        easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
        id: 'sidebar-reflow',
      });
    }
    sidebarPositions.current = next;
  }, [
    removeHome,
    prefs.data?.hiddenNavigation,
    prefs.data?.navigationOrder,
    prefs.data?.reduceMotion,
    installed.data,
    contributions.data,
  ]);
  const activePage = navigation.find((p) => p.path === location.pathname) ?? navigation[0];
  const isPluginPage =
    navigation.some(({ path, plugin }) => plugin && matchPath(path, location.pathname)) ||
    Boolean(matchPath('/plugin/:pluginId/:pageId', location.pathname));
  const embeddedPages = useMemo(
    () =>
      navigation.flatMap(({ path, plugin: id, embedded }) => {
        if (!embedded) return [];
        const plugin = installed.data?.find((plugin) => plugin.id === id && plugin.enabled);
        const entry = embeddedEntry(plugin);
        return plugin && entry
          ? [
              {
                key: JSON.stringify([plugin.id, plugin.version, entry, path]),
                id: plugin.id,
                entry,
                version: plugin.version,
                path,
              },
            ]
          : [];
      }),
    [installed.data, navigation],
  );
  const redirect = embeddedRedirect(navigation, location.pathname);
  const activeFrame = embeddedPages.find(({ path }) => path === location.pathname);
  // A bookmarked plugin route may outlive its installation.
  const missingPage =
    /^\/[a-z0-9_-]+$/.test(location.pathname) &&
    !['/settings', '/plugins'].includes(location.pathname) &&
    !activePage.plugin;
  const unavailable = missingPage || Boolean(activePage.embedded && !activeFrame);
  const declaredPages = useMemo(() => {
    const pages = new Map<string, { key: string; id: string }>();
    for (const page of [
      ...(contributions.data?.pages ?? []),
      ...(contributions.data?.settings ?? []),
    ]) {
      if (!page.entrypoint) continue;
      const plugin = installed.data?.find(({ id, enabled }) => id === page.pluginId && enabled);
      if (!plugin) continue;
      const path = pluginPagePath(page.pluginId, page.id);
      pages.set(path, {
        key: JSON.stringify([path, plugin.version, page.entrypoint]),
        id: plugin.id,
      });
    }
    return pages;
  }, [contributions.data, installed.data]);
  const activeDeclared = declaredPages.get(location.pathname);
  const startupTargets = useMemo(() => embeddedPages.map(({ key }) => key), [embeddedPages]);
  const otherPluginIds = useMemo(
    () =>
      (installed.data ?? [])
        .filter(({ id, enabled }) => enabled && !embeddedPages.some((page) => page.id === id))
        .map(({ id }) => id),
    [installed.data, embeddedPages],
  );
  const [startupData] = useState(createPluginStartupData);
  const preloadEnabled = general.data?.preloadPlugins === true;
  const atHome = location.pathname === '/';
  const homeReady = startupReady && (!isTauri() || !prefs.isPending);
  const mountDashboard = homeReady && !removeHome && (atHome || preloadEnabled);
  const preloads = usePluginPreloads(
    isTauri() &&
      startupReady &&
      !onStartupReady &&
      !prefs.isPending &&
      !general.isPending &&
      !installed.isPending,
    preloadEnabled,
    startupTargets,
    otherPluginIds,
    activeFrame?.key ?? activeDeclared?.key,
  );
  const warming = preloads.warming;
  const warmingFrame = embeddedPages.find(({ key }) => key === warming?.key);
  const availablePageKeys = useMemo(
    () => new Set([...embeddedPages, ...declaredPages.values()].map(({ key }) => key)),
    [declaredPages, embeddedPages],
  );
  const activePlugin = activeFrame ?? activeDeclared;
  const activeKey = activePlugin?.key;
  const retainedPages = useRetainedPluginPages(
    isTauri() && general.data?.retainPluginPages === true,
    activePlugin ? { key: activePlugin.key, pluginId: activePlugin.id, location } : undefined,
    availablePageKeys,
    maxPluginPages - Number(Boolean(activePlugin)) - Number(Boolean(warmingFrame)),
  );
  function retainedLocation(key: string) {
    return retainedPages.find((page) => page.key === key)?.location;
  }
  function pluginDestination(path: string) {
    const page = embeddedPages.find((page) => page.path === path) ?? declaredPages.get(path);
    const last = page && retainedLocation(page.key);
    return last ? locationUrl(last) : path;
  }
  function navigationIntent(target: string, task: () => void) {
    return {
      onPointerEnter: ({ pointerType }: PointerEvent<HTMLElement>) => {
        if (pointerType !== 'touch') preloads.scheduleIntent(target, task);
      },
      onFocus: () => preloads.scheduleIntent(target, task),
      onPointerLeave: () => preloads.cancelIntent(target),
      onBlur: () => preloads.cancelIntent(target),
    };
  }
  function pluginIntent(path: string) {
    const embedded = embeddedPages.find((page) => page.path === path);
    const page = embedded ?? declaredPages.get(path);
    if (
      !page ||
      page.id === activePlugin?.id ||
      retainedPages.some(({ pluginId }) => pluginId === page.id)
    ) {
      return {};
    }
    return navigationIntent(path, () => {
      if (embedded) preloads.warmOnIntent(embedded.key);
      else void client.prefetchQuery({ ...pluginOptionsQuery(page.id), gcTime: 120_000 });
    });
  }
  const onPageReady = startupReady && !prefs.isPending ? onStartupReady : undefined;
  useEffect(() => {
    if (!preloadEnabled) startupData.clear();
  }, [preloadEnabled, startupData]);
  useEffect(() => () => startupData.clear(), [startupData]);
  useEffect(() => {
    if (prefs.isSuccess && !ready) {
      store.setCollapsed(prefs.data?.collapsed ?? false);
      setReady(true);
    }
  }, [prefs.isSuccess, prefs.data, ready]);
  useEffect(() => {
    if (!isTauri()) return;
    const unlisten = listen('quick-capture', () => useAppStore.getState().setCapture(true));
    const changed = listen('data-changed', () => {
      startupData.clear();
      void client.invalidateQueries({ queryKey: ['records'] });
      void client.invalidateQueries({ queryKey: ['dashboard'] });
      void client.invalidateQueries({ queryKey: ['plugin-widget'] });
      void client.invalidateQueries({ queryKey: ['notifications'] });
    });
    const pluginChanges = ['plugins-changed', 'plugin-preferences-changed'].map((event) =>
      listen(event, startupData.clear).catch(() => undefined),
    );
    return () => {
      void unlisten.then((fn) => fn());
      void changed.then((fn) => fn());
      for (const listener of pluginChanges) void listener.then((stop) => stop?.()).catch(() => {});
    };
  }, [client, startupData]);
  useEffect(() => {
    if (removeHome && location.pathname === '/') return;
    store.openTab(location.pathname, activePage.title);
  }, [location.pathname, removeHome]);
  useEffect(() => {
    if (ready && startupReady)
      void settings.set('ui.session', store.tabs).catch((e) => store.notify(e.message, 'error'));
  }, [store.tabs, ready, startupReady]);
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
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        document.querySelector('[data-backup-restore], .storage-verification')
      )
        return;
      const match = (id: ShortcutId) => matchesShortcut(e, shortcutValue(id, shortcuts.data));
      if (match('search')) {
        e.preventDefault();
        store.setCommand(!useAppStore.getState().commandOpen);
      } else if (!isTauri() && matchesShortcut(e, captureShortcutValue(shortcuts.data))) {
        e.preventDefault();
        store.setCapture(true);
      } else if (match('home')) {
        e.preventDefault();
        navigate('/');
      } else if (match('settings')) {
        e.preventDefault();
        navigate('/settings');
      } else if (match('close')) {
        e.preventDefault();
        closeTab(location.pathname);
      } else if (match('restore')) {
        e.preventDefault();
        const tab = store.restoreTab();
        if (tab) navigate(tab.path);
      } else if (match('notifications')) {
        e.preventDefault();
        setNotificationsOpen(true);
      }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [location.pathname, shortcuts.data, store.tabs]);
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
        <nav ref={sidebarNav} aria-label="主要导航">
          {!removeHome && (
            <NavigationItem asChild title="主页" aria-label="主页">
              <NavLink to="/" end data-nav-key="/">
                <Home size={20} />
              </NavLink>
            </NavigationItem>
          )}
          {visibleTools.map((item) => (
            <NavigationItem key={item.path} asChild title={item.title} aria-label={item.title}>
              <NavLink
                to={pluginDestination(item.path)}
                data-nav-key={item.path}
                {...pluginIntent(item.path)}
              >
                <item.icon size={20} />
              </NavLink>
            </NavigationItem>
          ))}
          {contributions.data?.sidebar
            ?.filter(
              (n) => !navigation.some((p) => p.plugin === n.pluginId && p.pageId === n.pageId),
            )
            .map((n) => {
              const page = contributions.data?.pages?.find(
                (p) => p.pluginId === n.pluginId && p.id === n.pageId,
              );
              const Icon = resolveIcon(n.icon) ?? resolveIcon(page?.icon) ?? LayoutGrid;
              return (
                <NavigationItem
                  asChild
                  key={`${n.pluginId}:${n.id}`}
                  title={n.name || n.title || n.id}
                  aria-label={n.name || n.title || n.id}
                >
                  <NavLink
                    to={pluginDestination(pluginPagePath(n.pluginId, n.pageId))}
                    data-nav-key={`${n.pluginId}:${n.id}`}
                    {...pluginIntent(pluginPagePath(n.pluginId, n.pageId))}
                  >
                    <Icon size={20} />
                  </NavLink>
                </NavigationItem>
              );
            })}
        </nav>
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
            title={`搜索与命令 · ${formatShortcut(shortcutValue('search', shortcuts.data))}`}
            onClick={() => store.setCommand(true)}
          >
            <Search size={20} />
          </NavigationItem>
          <NavigationItem
            className="rail-button"
            aria-label="通知中心"
            title="通知中心"
            {...navigationIntent('notifications', () => {
              if (!notificationsOpen)
                void client.prefetchQuery({ ...notificationsQuery, retry: false });
            })}
            onClick={() => setNotificationsOpen(true)}
          >
            <span className="notification-bell">
              <Bell size={20} />
              {unread > 0 && <i aria-label={unread + ' 条未读通知'} />}
            </span>
          </NavigationItem>
          <div className="rail-divider" />
          {navigation.slice(-1).map((item) => (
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
        <main className="content" data-embedded-plugin={Boolean(activeFrame) || undefined}>
          {mountDashboard && (
            <div className="content dashboard-page" inert={!atHome}>
              <PageBoundary onStartupReady={atHome ? onPageReady : undefined}>
                <Suspense fallback={atHome ? <PageLoading /> : null}>
                  <Dashboard
                    active={atHome}
                    expand={prefs.data?.expandDashboard === true}
                    onStartupReady={atHome ? onPageReady : undefined}
                    onNotifications={openNotifications}
                  />
                </Suspense>
              </PageBoundary>
            </div>
          )}
          {embeddedPages.map(({ key, id, entry, version, path }) => {
            const last = retainedLocation(key);
            const speculative = warming?.intent === true && warming.key === key;
            if (key !== activeKey && !last && !speculative) return null;
            const finish = speculative ? () => preloads.finish(warming) : undefined;
            return (
              <PageBoundary
                key={key}
                onPreloadError={finish}
                onStartupReady={last || speculative ? undefined : onPageReady}
              >
                <PluginSurface
                  id={id}
                  entry={entry}
                  version={version}
                  pageKey={key}
                  startupData={startupData}
                  preloadRoute={speculative ? path : undefined}
                  preloadForIntent={speculative}
                  onPreloadComplete={finish}
                  retainedRoute={last && locationUrl(last)}
                  onStartupReady={last || speculative ? undefined : onPageReady}
                />
              </PageBoundary>
            );
          })}
          {Array.from(declaredPages.values(), ({ key }) => {
            const last = retainedLocation(key);
            if (key !== activeKey && !last) return null;
            return (
              <div key={key} hidden={Boolean(last)}>
                <PageBoundary onStartupReady={last ? undefined : onPageReady}>
                  <Routes location={last ?? location}>
                    <Route
                      path="/plugin/:pluginId/:pageId"
                      element={<PluginPage suspended={Boolean(last)} />}
                    />
                  </Routes>
                  {!last && <StartupRouteReady onReady={onPageReady} />}
                </PageBoundary>
              </div>
            );
          })}
          {warmingFrame && warming && !warming.intent && (
            <PageBoundary
              key={`preload:${warmingFrame.key}`}
              onPreloadError={() => preloads.finish(warming)}
            >
              <PluginSurface
                id={warmingFrame.id}
                entry={warmingFrame.entry}
                version={warmingFrame.version}
                pageKey={warmingFrame.key}
                startupData={startupData}
                preloadRoute={warmingFrame.path}
                onPreloadComplete={() => preloads.finish(warming)}
              />
            </PageBoundary>
          )}
          <PageBoundary key={location.pathname} onStartupReady={onPageReady}>
            {(!homeReady && atHome) ||
            (isTauri() && (isPluginPage || missingPage) && installed.isPending) ? (
              <PageLoading />
            ) : redirect ? (
              <Navigate
                replace
                to={{ pathname: redirect, search: location.search, hash: location.hash }}
                state={location.state}
              />
            ) : unavailable ? (
              <>
                <Empty
                  title="这个插件不可用"
                  description={
                    isTauri()
                      ? '安装并启用后即可继续访问原有数据。'
                      : '请在 Islune 桌面应用中打开已安装的插件。'
                  }
                  action={<Button onClick={() => navigate(pluginManagementPath)}>管理插件</Button>}
                />
                <StartupRouteReady onReady={onPageReady} />
              </>
            ) : activeKey || (atHome && mountDashboard) ? null : (
              <Suspense fallback={<PageLoading />}>
                <Routes>
                  <Route
                    path="/"
                    element={
                      isTauri() && installed.isPending ? (
                        <PageLoading />
                      ) : (
                        <Navigate to={homeFallback} replace />
                      )
                    }
                  />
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
                {location.pathname !== '/' && <StartupRouteReady onReady={onPageReady} />}
              </Suspense>
            )}
          </PageBoundary>
        </main>
      </div>
      <NotificationCenter open={notificationsOpen} onOpenChange={setNotificationsOpen} />
      <CommandPalette />
      <QuickCapture />
      {ready && !onStartupReady && <IncomingClone />}
      <Onboarding ready={ready && !onStartupReady} />
      <CatalogPluginUpdateController />
      {ready && !onStartupReady && <PluginDataPrompts notify={store.notify} />}
      <div className="toasts" aria-live="polite">
        {store.toasts.map((t) => (
          <Toast
            key={t.id}
            kind={t.kind}
            duration={t.duration}
            description={t.description}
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
function Onboarding({ ready }: { ready: boolean }) {
  const navigation = useNavigation();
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
        step === 0 ? '欢迎来到 Islune' : step === 1 ? '让 Islune 适合你' : '你的数据，由你掌握'
      }
      description={
        step === 0
          ? '把笔记、日程、灵感与生活安排，放在触手可及的地方。'
          : step === 1
            ? '选择需要启用的工具，之后可随时调整。'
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
          {navigation.slice(1, -1).map((n) => (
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
          同步为可选功能，跳过也能完整使用本地功能。你可以在「隐私与数据安全」中查看根秘钥和设置保护口令。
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

function PluginPage({ suspended = false }: { suspended?: boolean }) {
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
  if (registry.isPending) return <PageLoading />;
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
          loading={<PageLoading />}
          suspended={suspended}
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
