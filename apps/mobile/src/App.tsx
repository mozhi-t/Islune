import { Button, DialogHost, QueryError, Toast, ToastProvider, ToastViewport } from '@islune/ui';
import { applyUiAppearance, useThemeScheme } from '@islune/ui/appearance';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AppWindow, ArrowRight } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  call,
  getSetting,
  hasPluginSettings,
  navigationKey,
  preferenceKey,
  setSetting,
  supportsMobile,
  type Contributions,
  type InstalledPlugin,
  type Notify,
  type OpenResource,
  type PluginPage as Page,
  type Preferences,
} from './api';
import { Dashboard } from './Dashboard';
import { HomeTools, type HomeActions } from './HomeTools';
import { Navigation } from './Navigation';
import { useStartupUpdateCheck } from './MobileUpdates';
import {
  maxPluginPages,
  useRetainedPluginPages,
} from '../../desktop/src/pages/plugins/useRetainedPluginPages';
import { PageStage } from './PageStage';
import { PluginPage, PluginPageLoading } from './PluginPage';
import { useMobileShortcuts } from './MobileShortcuts';
import { adjacentSection, type GestureAction } from './gestures';
import type { ShortcutId } from '../../desktop/src/services/shortcuts';
import { Settings, mobileSection, parentPanel, type SettingsSection } from './Settings';
import { pluginPagePath } from '../../desktop/src/plugin-system/registry';
import { PluginDataPrompts } from '../../desktop/src/plugin-system/PluginData';

import { useLocation, useNavigate } from 'react-router';
import { flushAll } from '../../desktop/src/services/autosave';
import { useAppStore } from '../../desktop/src/stores/app';
import { IncomingClone } from '../../desktop/src/components/sync-clone/SyncClone';
import { MobileLaunch, useLaunchReady } from './MobileLaunch';
import { Startup } from './Startup';
import { pluginBack } from './surface';
import { CatalogPluginUpdateController } from '../../desktop/src/pages/plugins/CatalogPluginUpdates';
import { PluginSettingsPanel } from '../../desktop/src/pages/plugins/PluginSettingsPanel';
import { Tour } from './Tour';
import { QuickCapture, type SharedText } from './QuickCapture';

function storeActivity() {
  let at = 0;
  const record = () => {
    if (Date.now() - at < 1500 || document.querySelector('.privacy-lock-screen')) return;
    at = Date.now();
    void call('privacy_password_activity').catch(() => {});
  };
  document.addEventListener('pointerdown', record, true);
  document.addEventListener('keydown', record, true);
  const save = () => {
    if (document.hidden) void flushAll().catch(() => {});
  };
  document.addEventListener('visibilitychange', save);
  return () => {
    document.removeEventListener('pointerdown', record, true);
    document.removeEventListener('keydown', record, true);
    document.removeEventListener('visibilitychange', save);
  };
}

export function App() {
  const [tour, setTour] = useState(false);
  const [shares, setShares] = useState<SharedText[]>([]);
  const shared = shares[0];
  const consumeShare = useCallback(() => {
    if (shared) setShares((queue) => (queue[0] === shared ? queue.slice(1) : queue));
  }, [shared]);
  const [inboxRequest, setInboxRequest] = useState(false);
  // Both the first-run wizard and the workspace apply the shared theme to <html>.
  useEffect(() => {
    if (!isTauri()) return;
    const root = document.documentElement;
    let previous: string | undefined;
    let disposed = false;
    const sync = () => {
      const { theme, themeMode } = root.dataset;
      if (!themeMode || !theme) return;
      const key = `${themeMode}:${theme}`;
      if (previous === key) return;
      previous = key;
      void call('mobile_system_bars', {
        dark: theme === 'dark',
        followSystem: themeMode === 'system',
      }).catch(() => {
        if (previous === key) previous = undefined;
      });
    };
    const observer = new MutationObserver(sync);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-theme-mode'],
    });
    if (root.dataset.themeMode) sync();
    else {
      // The native background is available before vault access. Never let a slow
      // reply overwrite the wizard or the user's decrypted preferences.
      void call<{ dark: boolean }>('mobile_system_bars')
        .catch(() => null)
        .then((initial) => {
          if (disposed || root.dataset.themeMode) return;
          const dark = initial?.dark ?? matchMedia('(prefers-color-scheme: dark)').matches;
          applyUiAppearance(dark ? 'dark' : 'light');
        });
    }
    return () => {
      disposed = true;
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    const listener = listen('mobile-back', () => {
      if (document.querySelector('.startup-splash')) {
        // Dismiss a preview without navigating the inert page behind it.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        return;
      }
      const popups = document.querySelectorAll<HTMLElement>(
        '[role="dialog"]:not([data-exiting]),[role="menu"],[role="listbox"],.islune-dialog-backdrop:not([data-exiting="true"])',
      );
      const top = popups.item(popups.length - 1);
      if (top) {
        const active = document.activeElement;
        (active && top.contains(active) ? active : top).dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
        return;
      }
      if (!window.dispatchEvent(new CustomEvent('islune-back', { cancelable: true }))) return;
      const button = document.querySelector<HTMLElement>('[data-setup-back]');
      if (button) button.click();
      else if (window.dispatchEvent(new CustomEvent('mobile-shell-back', { cancelable: true })))
        void call('mobile_finish').catch(() => {});
    });
    const inbox = listen('mobile-inbox', () => setInboxRequest(true));
    const share = listen<SharedText>('mobile-share', ({ payload }) =>
      setShares((queue) => {
        // A locked workspace or another dialog may hold up review. Bound pending text
        // to eight 128 KiB shares and surface overflow instead of replacing earlier drafts.
        if (queue.at(-1)?.overflow) return queue;
        return [
          ...queue,
          queue.length < 8 ? payload : { text: '', tooLarge: false, overflow: true },
        ];
      }),
    );
    void Promise.all([listener, inbox, share])
      .then(() => call('mobile_back_listener'))
      .catch(() => {});
    return () => {
      for (const stop of [listener, inbox, share])
        void stop.then((dispose) => dispose()).catch(() => {});
    };
  }, []);
  return (
    <>
      <ToastProvider />
      <DialogHost />
      <MobileLaunch>
        <Startup onTour={() => setTour(true)}>
          <Shell
            tour={tour}
            shared={shared}
            consumeShare={consumeShare}
            setTour={setTour}
            inboxRequest={inboxRequest}
            consumeInbox={() => setInboxRequest(false)}
          />
        </Startup>
      </MobileLaunch>
    </>
  );
}

const pluginsKey = ['mobile-plugins'];
type Section = 'home' | 'apps' | 'settings';
type Screen = { id: string; section: Section; order: number; page?: Page; revision?: number };
const homeScreen: Screen = { id: 'home', section: 'home', order: 0 };

// Retain resource links across WebView recreation, but never replay an action such as
// creating a note. Only the first ready session for this navigation can claim it.
function pendingCommand(command: string) {
  let pending: string | undefined = command;
  return () => {
    const value = pending;
    pending = undefined;
    return value;
  };
}

function Shell({
  tour,
  shared,
  consumeShare,
  setTour,
  inboxRequest,
  consumeInbox,
}: {
  tour: boolean;
  shared?: SharedText;
  consumeShare: () => void;
  setTour: (open: boolean) => void;
  inboxRequest: boolean;
  consumeInbox: () => void;
}) {
  const [inbox, setInbox] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [capture, setCapture] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const toasts = useAppStore((store) => store.toasts);
  const [target, setTarget] = useState<Page>();
  // A plugin handles its own inner history. Remember the source only when it
  // opens a different page, so Android Back can restore the originating record.
  const trail = useRef<Pick<Page, 'key' | 'route'>[]>([]);
  const currentRoute = useRef<string | undefined>(undefined);
  const lastRoutes = useRef(new Map<string, string>());
  const switching = useRef(false);
  const [startup, setStartup] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const [covered, setCovered] = useState(0);
  const client = useQueryClient();
  const adopting = '__ISLUNE_STORAGE_ADOPTION__' in window;
  const [requestedSection, setSection] = useState<Section>(adopting ? 'settings' : 'home');
  const [{ panel, anchor }, setSettings] = useState<{
    panel: SettingsSection | null;
    anchor?: string;
  }>({ panel: adopting ? 'sync' : null });
  const [menu, setMenu] = useState(false);
  const [options, setOptions] = useState<{ id: string; open: boolean }>();
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [picked, setPicked] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<{ text: string; kind: string }>();
  const [pluginPrompt, setPluginPrompt] = useState(false);
  const notify: Notify = useCallback((text, kind = 'success') => setNotice({ text, kind }), []);
  const preferences = useQuery({
    queryKey: [preferenceKey],
    queryFn: () => getSetting<Preferences>(preferenceKey),
  });
  const hideHome = preferences.data?.removeHome === true;
  const section = requestedSection === 'home' && hideHome ? 'apps' : requestedSection;
  const saved = useQuery({
    queryKey: [navigationKey],
    queryFn: () => getSetting<string>(navigationKey),
  });
  const order = useQuery({
    queryKey: ['ui.mobileOrder'],
    queryFn: () => getSetting<string[]>('ui.mobileOrder'),
  });
  const landing = useQuery({
    queryKey: ['ui.mobileStartup'],
    queryFn: () => getSetting<string>('ui.mobileStartup'),
  });
  const inventory = useQuery({
    queryKey: pluginsKey,
    queryFn: async () => {
      const [plugins, contributions] = await Promise.all([
        call<InstalledPlugin[]>('plugin_list'),
        call<Contributions>('plugin_contributions'),
      ]);
      const available = plugins.filter(supportsMobile);
      client.setQueryData(['plugins'], available);
      return { plugins: available, contributions };
    },
  });
  const launching = !!useLaunchReady(startup && (section !== 'home' || inventory.isError));
  useStartupUpdateCheck(startup && !launching && !tour && !adopting, notify);
  const installed = inventory.data?.plugins ?? [];
  const enabled = new Map(
    installed.filter((plugin) => plugin.enabled).map((plugin) => [plugin.id, plugin]),
  );
  const configured = options && enabled.get(options.id);
  useEffect(() => {
    if (options && !configured && inventory.isSuccess) setOptions(undefined);
  }, [options, configured, inventory.isSuccess]);
  const pages: Page[] = installed.flatMap((plugin) =>
    (inventory.data?.contributions.pages ?? [])
      .filter(
        (page) =>
          enabled.has(page.pluginId) &&
          page.pluginId === plugin.id &&
          (plugin.entrypoints.ui || page.entrypoint),
      )
      .map((page) => ({
        ...page,
        key: `${page.pluginId}/${page.id}`,
        title: page.name || page.title || plugin.name,
        isolated:
          !!plugin.entrypoints.ui &&
          (!page.entrypoint || !!page.mobilePath || !!plugin.entrypoints.mobileUi),
        embedded: plugin.entrypoints.surface === 'embedded',
      })),
  );
  const positions = new Map(
    (Array.isArray(order.data) ? order.data : []).map((id, index) => [id, index]),
  );
  pages.sort((a, b) => (positions.get(a.key) ?? Infinity) - (positions.get(b.key) ?? Infinity));
  // Hiding a navigation entry must not break a search result or a link to the same page.
  const hiddenNavigation = Array.isArray(preferences.data?.hiddenNavigation)
    ? preferences.data.hiddenNavigation
    : undefined;
  const visiblePages = pages.filter((item) => !hiddenNavigation?.includes(item.key));
  const widgetDefinitions = (inventory.data?.contributions.widgets ?? []).filter((widget) =>
    enabled.has(widget.pluginId),
  );
  const key = picked ?? saved.data;
  // Never start the first plugin while the configured landing page is still unknown.
  const awaitingStart = hideHome && requestedSection === 'home' && !startup;
  const selected = awaitingStart
    ? undefined
    : ((section === 'apps' && target ? pages.find((item) => item.key === target.key) : undefined) ??
      visiblePages.find((item) => item.key === key) ??
      (key || section === 'apps' ? visiblePages[0] : undefined));
  const page =
    target && target.key === selected?.key
      ? {
          ...selected,
          route: target.route,
          settings: target.settings,
          takeCommand: target.takeCommand,
          payload: target.payload,
        }
      : selected;
  const prefs = { retainPluginPages: true, ...preferences.data };
  // Keep only stable navigation arguments. The inventory creates new page
  // objects on every render, and a plugin update invalidates the old views.
  const cacheKey = (item: Page) => revision + ':' + item.key;
  const foreground = section === 'apps' && page && !page.settings ? page : undefined;
  const cached = useRetainedPluginPages(
    prefs.retainPluginPages,
    foreground
      ? {
          key: cacheKey(foreground),
          pluginId: foreground.pluginId,
          location: target?.key === foreground.key ? target : undefined,
        }
      : undefined,
    new Set(
      pages
        .filter(
          (entry) => !(section === 'apps' && page?.settings && entry.pluginId === page.pluginId),
        )
        .map(cacheKey),
    ),
    maxPluginPages - Number(section === 'apps' && !!page),
  );
  const keep: Screen[] = hideHome ? [] : [homeScreen];
  for (const visit of cached) {
    const kept = visit.location ?? pages.find((entry) => cacheKey(entry) === visit.key);
    if (kept)
      keep.push({ id: 'apps:' + kept.key, section: 'apps', order: 1, page: kept, revision });
  }
  const scheme = useThemeScheme(prefs.theme);
  const [systemReduce, setSystemReduce] = useState(
    () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const reduced = !!prefs.reduceMotion || systemReduce;
  const appearanceReady = useRef(false);
  const writes = useRef(Promise.resolve());
  const back = useRef(() => {});
  const nativeAnchor = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLElement>(null);

  const persist = useCallback(
    (value: string) => {
      setPicked(value);
      writes.current = writes.current
        .then(async () => {
          await setSetting(navigationKey, value);
          client.setQueryData([navigationKey], value);
        })
        .catch((error: Error) => notify(error.message, 'error'));
    },
    [client, notify],
  );

  useEffect(storeActivity, []);
  useEffect(() => {
    if (
      shared &&
      startup &&
      !launching &&
      !adopting &&
      !tour &&
      !inbox &&
      !overlay &&
      !pluginPrompt &&
      !menu
    ) {
      setCapture(true);
    }
  }, [shared, startup, launching, adopting, tour, inbox, overlay, pluginPrompt, menu]);
  useEffect(() => {
    if (
      startup ||
      landing.isPending ||
      preferences.isPending ||
      inventory.isPending ||
      saved.isPending ||
      order.isPending
    )
      return;
    setStartup(true);
    if (adopting || tour || inboxRequest || requestedSection !== 'home') return;
    const start =
      landing.data === 'last'
        ? (visiblePages.find((item) => item.key === saved.data) ?? visiblePages[0])
        : pages.find((item) => item.key === landing.data);
    if (start) {
      persist(start.key);
      setTarget(start);
      setSection('apps');
    } else if (landing.data === 'settings') setSection('settings');
  }, [
    startup,
    landing.isPending,
    landing.data,
    preferences.isPending,
    saved.data,
    inventory.isPending,
    saved.isPending,
    order.isPending,
    adopting,
    tour,
    requestedSection,
    pages,
    persist,
    inboxRequest,
  ]);
  useEffect(() => {
    if (!startup || launching || adopting || !inboxRequest || tour) return;
    if (inbox) {
      consumeInbox();
      void client.invalidateQueries({ queryKey: ['notifications'] });
      return;
    }
    // Wait for the current edit or permission prompt to close before opening a second dialog.
    if (overlay || pluginPrompt || capture) return;
    void change(() => {
      if (!hideHome) {
        setSection('home');
        setTarget(undefined);
      }
      setInbox(true);
      consumeInbox();
      void client.invalidateQueries({ queryKey: ['notifications'] });
    });
  }, [
    startup,
    launching,
    adopting,
    inboxRequest,
    tour,
    inbox,
    overlay,
    pluginPrompt,
    capture,
    hideHome,
  ]);
  useEffect(() => {
    if (location.pathname !== '/settings') return;
    const destination = new URLSearchParams(location.search).get('section');
    const target = location.state?.settingsTarget;
    visit(
      'settings',
      mobileSection(destination ?? '') ?? null,
      typeof target === 'string' && /^setting-[a-z0-9-]+$/.test(target) ? target : undefined,
    );
    void navigate('/', { replace: true });
  }, [location, navigate]);
  useEffect(() => {
    const check = () => {
      setOverlay(
        !!document.querySelector(
          '.startup-splash,[role="dialog"]:not(.mobile-app-menu):not([data-exiting]),.islune-dialog-backdrop:not([data-exiting="true"]),[role="listbox"],[role="menu"]',
        ),
      );
      const notices = Array.from(
        document.querySelectorAll<HTMLElement>('.islune-toast-region [data-slot="toast"]'),
      );
      setCovered(
        Math.max(
          0,
          ...notices.map((element) =>
            Math.max(element.offsetHeight + 18, element.getBoundingClientRect().bottom),
          ),
        ),
      );
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', check);
    check();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', check);
    };
  }, []);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setSystemReduce(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('mobile-reduce-motion', reduced);
    root.classList.toggle('reduce-motion', reduced);
    root.classList.toggle('mobile-solid', !!prefs.reduceTransparency);
    root.classList.toggle('mobile-contrast', !!prefs.highContrast);
    root.classList.toggle('high-contrast', !!prefs.highContrast);
  }, [reduced, prefs.reduceTransparency, prefs.highContrast]);

  useLayoutEffect(() => {
    useAppStore.getState().setTheme(scheme);
    document.documentElement.dataset.themeMode = prefs.theme ?? 'light';
    applyUiAppearance(scheme, prefs.accentColor, appearanceReady.current && !reduced);
    appearanceReady.current = preferences.isSuccess;
  }, [scheme, prefs.theme, prefs.accentColor, preferences.isSuccess, reduced]);

  useEffect(() => {
    if (!inventory.isSuccess || !saved.isSuccess || awaitingStart) return;
    if (key && page?.key !== key) {
      if (page) persist(page.key);
      else {
        persist('');
        setMenu(false);
      }
    }
  }, [inventory.isSuccess, saved.isSuccess, awaitingStart, key, page?.key, persist]);

  useEffect(() => {
    const onBack = (event: Event) => {
      event.preventDefault();
      back.current();
    };
    window.addEventListener('mobile-shell-back', onBack);
    const keyboardEvents = listen<boolean>('mobile-keyboard', ({ payload }) => {
      setKeyboardVisible(payload);
      if (payload) setMenu(false);
    });
    const events = [
      listen('plugins-changed', () => {
        void client.invalidateQueries({ queryKey: ['plugin-settings-options'] });
        void client.invalidateQueries({ queryKey: ['mobile-cached-plugins'] });
        void client.invalidateQueries({ queryKey: ['capture-targets'] });
        void client.invalidateQueries({ queryKey: ['recent-command'] });
        void client.invalidateQueries({ queryKey: pluginsKey });
        lastRoutes.current.clear();
        setRevision((value) => value + 1);
      }),
      listen('plugin-data-changed', () => {
        void client.invalidateQueries({ queryKey: ['plugin-widget'] });
        void client.invalidateQueries({ queryKey: ['mobile-search'] });
      }),
      listen('data-changed', () => {
        void client.invalidateQueries({ queryKey: ['recent-command'] });
        void client.invalidateQueries({ queryKey: ['plugin-widget'] });
        void client.invalidateQueries({ queryKey: ['mobile-data'] });
        void client.invalidateQueries({ queryKey: ['mobile-dashboard'] });
        void client.invalidateQueries({ queryKey: ['mobile-search'] });
      }),
      listen('backup-restored', () => {
        setPicked(undefined);
        void client.invalidateQueries();
      }),
      listen<{ title: string; body?: string }>('mobile-reminder', ({ payload }) => {
        useAppStore.getState().showToast({
          id: crypto.randomUUID(),
          message: payload.title,
          description: payload.body,
          kind: 'info',
        });
      }),
      listen('notifications-changed', () => {
        void client.invalidateQueries({ queryKey: ['notifications'] });
      }),
      keyboardEvents,
    ];
    return () => {
      window.removeEventListener('mobile-shell-back', onBack);
      events.forEach((event) => {
        void event.then((remove) => remove()).catch(() => {});
      });
    };
  }, [client, notify]);

  async function change(action: () => void) {
    if (switching.current) return;
    switching.current = true;
    try {
      await flushAll();
      setMenu(false);
      action();
    } catch (failure) {
      notify((failure as Error).message, 'error');
    } finally {
      switching.current = false;
    }
  }

  function visit(
    to: 'home' | 'settings',
    destination: SettingsSection | null = null,
    target?: string,
  ) {
    void change(() => {
      setSection(to);
      setTarget(undefined);
      if (to === 'settings') setSettings({ panel: destination, anchor: target });
    });
  }

  function choose(item: Page, via: 'menu' | 'link' | 'back' = 'menu') {
    void change(() => {
      if (via === 'menu') trail.current = [];
      if (via === 'link' && page) {
        trail.current = [
          ...trail.current.slice(-15),
          { key: page.key, route: currentRoute.current ?? page.route },
        ];
      }
      if (via === 'back') trail.current.pop();
      const previous = cached.find((entry) => entry.key === cacheKey(item));
      const last = previous && lastRoutes.current.get(previous.key);
      const resume =
        previous &&
        !item.settings &&
        !item.takeCommand &&
        item.payload === undefined &&
        (!item.route || (via === 'back' && item.route === last));
      currentRoute.current = resume ? (last ?? previous.location?.route) : item.route;
      if (item.key !== key) persist(item.key);
      setTarget(
        resume
          ? previous.location
          : hiddenNavigation?.includes(item.key) ||
              item.route ||
              item.settings ||
              item.takeCommand ||
              item.payload !== undefined
            ? item
            : undefined,
      );
      setSection('apps');
    });
  }

  const openResource: OpenResource = (pluginId, resourceId, pageId, payload, command) => {
    const item =
      pages.find((entry) => entry.pluginId === pluginId && (!pageId || entry.id === pageId)) ??
      pages.find((entry) => entry.pluginId === pluginId);
    if (!item) {
      notify('请先安装并启用对应插件', 'error');
      return;
    }
    choose({
      ...item,
      route: resourceId ? '/' + item.id + '?id=' + encodeURIComponent(resourceId) : undefined,
      payload: payload ?? (resourceId ? { resourceId } : undefined),
      takeCommand: command ? pendingCommand(command) : undefined,
    });
  };
  function openConfiguration(plugin: InstalledPlugin) {
    if (!hasPluginSettings(plugin)) return;
    const item = pages.find(
      (entry) => entry.pluginId === plugin.id && entry.embedded && entry.isolated,
    );
    // Declarative plugins can expose settings without contributing a page at all.
    if (!item) {
      setOptions({ id: plugin.id, open: true });
      return;
    }
    choose({ ...item, settings: { plugin, title: plugin.name + '设置' } });
  }
  function closePlugin() {
    if (page?.settings) return visit('settings', 'plugins');
    while (trail.current.length) {
      const last = trail.current.at(-1)!;
      const previous = pages.find((item) => item.key === last.key);
      if (previous) return choose({ ...previous, route: last.route }, 'back');
      // A disabled or uninstalled provider cannot be reopened.
      trail.current.pop();
    }
    if (hideHome) finish();
    else visit('home');
  }
  function followRoute(value: string, owner: string) {
    const path = value.split(/[?#]/, 1)[0];
    // Short paths belong to the sender. SDK resource links name a provider
    // and page explicitly and must still resolve to an enabled mobile page.
    const destination = pages.find(
      (item) =>
        (item.pluginId === owner && path === '/' + item.id) ||
        path === pluginPagePath(item.pluginId, item.id),
    );
    if (!destination) return;
    const route = '/' + destination.id + value.slice(path.length);
    if (section === 'apps' && destination.key === page?.key) {
      currentRoute.current = route;
      lastRoutes.current.set(cacheKey(destination), route);
      return;
    }
    choose({ ...destination, route }, section === 'apps' ? 'link' : 'menu');
  }
  back.current = () => {
    if (menu) {
      setMenu(false);
      return;
    }
    if (section === 'settings' && panel) {
      void change(() => setSettings({ panel: parentPanel(panel) }));
      return;
    }
    if (section === 'apps') {
      void pluginBack()
        .then((handled) => {
          if (!handled) closePlugin();
        })
        .catch((error: Error) => notify(error.message, 'error'));
      return;
    }
    if (section !== 'home') {
      visit('home');
      return;
    }
    finish();
  };
  function finish() {
    void change(
      () => void call('mobile_finish').catch((error: Error) => notify(error.message, 'error')),
    );
  }

  const screen: Screen =
    section === 'home'
      ? homeScreen
      : section === 'settings'
        ? { id: 'settings', section, order: 2 }
        : {
            id: `apps:${page?.key ?? ''}`,
            section,
            order:
              1 +
              (page
                ? (pages.findIndex((item) => item.key === page.key) + 1) / (pages.length + 1)
                : 0),
            page,
            revision,
          };

  const closed = useRef<{ panel: SettingsSection | null } | Pick<Page, 'key' | 'route'> | null>(
    null,
  );
  const actionsEnabled =
    startup &&
    !launching &&
    !tour &&
    !pluginPrompt &&
    !menu &&
    !overlay &&
    !adopting &&
    !capture &&
    !inbox &&
    !searchOpen;
  function openApps() {
    if (section === 'apps' && visiblePages.length) setMenu((open) => !open);
    else if (page ?? visiblePages[0]) choose((page ?? visiblePages[0])!);
    else void change(() => setSection('apps'));
  }
  function runAction(action: ShortcutId | GestureAction) {
    const id =
      action === 'previous' || action === 'next'
        ? adjacentSection(section, action === 'next', hideHome)
        : action;
    if (id === 'apps' || (id === 'home' && hideHome)) return openApps();
    if (id === 'capture') return void change(() => setCapture(true));
    if (id === 'home') return visit('home');
    if (id === 'settings') return visit('settings');
    if (id === 'notifications' || id === 'search') {
      void change(() => {
        if (!hideHome) {
          setSection('home');
          setTarget(undefined);
        }
        if (id === 'search') setSearchOpen(true);
        else setInbox(true);
      });
    } else if (id === 'close') {
      if (section === 'settings') {
        closed.current = { panel };
        back.current();
      } else if (page && section === 'apps' && !hideHome) {
        closed.current = { key: page.key, route: currentRoute.current ?? page.route };
        visit('home');
      }
    } else if (id === 'restore') {
      const last = closed.current;
      if (!last) return;
      closed.current = null;
      if ('panel' in last) return visit('settings', last.panel);
      const restored = pages.find((item) => item.key === last.key);
      if (restored) choose({ ...restored, route: last.route });
    }
  }
  useMobileShortcuts(actionsEnabled, runAction);

  const tools: HomeActions = {
    searchOpen,
    setSearchOpen,
    inbox,
    setInbox,
    plugins: installed,
    pages,
    openSync: () => visit('settings', 'sync'),
    openUpdates: () => visit('settings', 'update'),
    openResource,
    commands: inventory.data?.contributions.commands ?? [],
    openConfiguration,
    capture: () => setCapture(true),
    notify,
    manage: () => visit('settings', 'plugins'),
  };

  return (
    <div className="mobile-shell" data-keyboard-visible={keyboardVisible}>
      <div className="mobile-native-anchor" ref={nativeAnchor} aria-hidden="true" />
      <PageStage screen={screen} keep={keep} reduced={reduced}>
        {(item, { active, moving, direction, vertical, outgoing }) => {
          if (item.section === 'home')
            return hideHome ? null : (
              <Dashboard
                active={active}
                covered={covered}
                tools={tools}
                suspended={launching || moving || menu || overlay || pluginPrompt || tour}
                onRoute={followRoute}
                definitions={widgetDefinitions}
                pluginRevision={revision}
                ready={startup && inventory.isSuccess}
              />
            );
          if (item.section === 'settings')
            return (
              <Settings
                panel={panel}
                anchor={anchor}
                entering={moving}
                select={(value, anchor) => void change(() => setSettings({ panel: value, anchor }))}
                openConfiguration={openConfiguration}
                startTour={() => {
                  if (!hideHome) visit('home');
                  setTour(true);
                }}
                pages={pages}
                prefs={prefs}
                preferencesReady={preferences.isSuccess}
                plugins={installed}
                notify={notify}
                reduced={reduced}
              />
            );
          return (
            <div className="mobile-app-route">
              {item.page ? (
                <PluginPage
                  key={item.revision}
                  page={item.page}
                  onRoute={(route) => {
                    if (active && item.page && !item.page.settings)
                      followRoute(route, item.page.pluginId);
                  }}
                  onClose={closePlugin}
                  anchor={nativeAnchor}
                  dock={dock}
                  active={active}
                  moving={moving}
                  covered={covered}
                  suspended={launching || menu || pluginPrompt || overlay || tour}
                  blocked={active && !!outgoing?.page?.isolated}
                  direction={direction}
                  vertical={vertical}
                  reduced={reduced}
                />
              ) : awaitingStart || inventory.isPending ? (
                <PluginPageLoading />
              ) : (
                <div className="mobile-page mobile-empty">
                  <AppWindow size={28} />
                  <h1>应用</h1>
                  <QueryError error={inventory.error} retry={inventory.refetch} />
                  {pages.length ? (
                    <>
                      <p>所有应用入口均已隐藏，可在首页与导航中重新显示。</p>
                      <Button
                        variant="primary"
                        onClick={() => visit('settings', 'home-navigation')}
                      >
                        首页与导航
                        <ArrowRight size={17} />
                      </Button>
                    </>
                  ) : (
                    <>
                      <p>从插件管理安装或启用一个带页面的插件。</p>
                      <Button variant="primary" onClick={() => visit('settings', 'plugins')}>
                        插件管理
                        <ArrowRight size={17} />
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        }}
      </PageStage>
      <Navigation
        dock={dock}
        gesturesEnabled={actionsEnabled}
        onGesture={runAction}
        shortcuts={hideHome ? <HomeTools {...tools} compact /> : undefined}
        section={section}
        page={page}
        pages={visiblePages}
        hidden={keyboardVisible}
        menu={menu && section === 'apps' && visiblePages.length > 0}
        setMenu={setMenu}
        visit={visit}
        choose={choose}
        reduced={reduced}
        open={openApps}
      />
      <QuickCapture
        open={capture}
        close={() => setCapture(false)}
        plugins={installed}
        shared={shared}
        consume={consumeShare}
        manage={() => visit('settings', 'plugins')}
        notify={notify}
      />
      {options && configured && (
        <PluginSettingsPanel
          key={configured.id}
          plugin={configured}
          title={configured.name + '设置'}
          open={options.open}
          onClose={() =>
            setOptions((active) => (active === options ? { ...active, open: false } : active))
          }
          onExited={() =>
            setOptions((active) => (active === options && !active.open ? undefined : active))
          }
        />
      )}
      <IncomingClone />
      <CatalogPluginUpdateController />
      {tour && <Tour close={() => setTour(false)} />}
      <PluginDataPrompts notify={notify} onVisibilityChange={setPluginPrompt} />
      <ToastViewport aria-live="polite">
        {toasts.map((entry) => (
          <Toast
            key={entry.id}
            kind={entry.kind}
            description={entry.description}
            action={entry.action}
            duration={entry.duration}
            onClose={() => useAppStore.getState().dismissToast(entry.id)}
          >
            {entry.message}
          </Toast>
        ))}
        {notice && (
          <Toast kind={notice.kind} onClose={() => setNotice(undefined)}>
            {notice.text}
          </Toast>
        )}
      </ToastViewport>
    </div>
  );
}
