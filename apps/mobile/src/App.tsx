import {
  Button,
  DialogHost,
  Field,
  Input,
  Loading,
  QueryError,
  Textarea,
  Toast,
  ToastProvider,
  ToastViewport,
} from '@islune/ui';
import { applyUiAppearance, useThemeScheme } from '@islune/ui/appearance';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AppWindow, ArrowRight, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  call,
  getSetting,
  HostError,
  navigationKey,
  preferenceKey,
  setSetting,
  type Contributions,
  type InstalledPlugin,
  type Notify,
  type PluginPage as Page,
  type Preferences,
} from './api';
import { Dashboard } from './Dashboard';
import { Navigation } from './Navigation';
import { PageStage } from './PageStage';
import { PluginPage, PluginPageLoading } from './PluginPage';
import { Settings, type SettingsSection } from './Settings';
import { PluginDataPrompts } from '../../desktop/src/plugin-system/PluginData';

export function App() {
  const [ready, setReady] = useState(false);
  return (
    <>
      <ToastProvider />
      <DialogHost />
      {ready ? <Shell /> : <Vault onReady={() => setReady(true)} />}
    </>
  );
}

function Vault({ onReady }: { onReady: () => void }) {
  const mounted = useRef(false);
  const [status, setStatus] = useState<'checking' | 'choose' | 'error'>('checking');
  const [error, setError] = useState('');
  const [recover, setRecover] = useState(false);
  const [key, setKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);

  async function unlock(action: 'retry' | 'initialize' | 'restore') {
    setBusy(true);
    setError('');
    try {
      if (
        await call<boolean>('mobile_vault_open', {
          action,
          recoveryKey: action === 'restore' ? key : null,
          passphrase: action === 'restore' && passphrase ? passphrase : null,
        })
      )
        onReady();
      else setStatus('choose');
    } catch (error) {
      if (error instanceof HostError && error.code === 'VAULT_NEW') setStatus('choose');
      else {
        setStatus('error');
        setError((error as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!isTauri() || mounted.current) return;
    mounted.current = true;
    void unlock('retry');
  }, []);

  return (
    <main className="mobile-vault mobile-page">
      <span className="vault-icon">
        <ShieldCheck size={26} />
      </span>
      <h1>Islune</h1>
      {!isTauri() ? (
        <p>请在 Android 宿主内打开 Islune，以使用数据库和插件。</p>
      ) : (
        <>
          <p>{status === 'checking' ? '正在打开数据库…' : '创建本地加密数据库，或从备份恢复。'}</p>
          {error && (
            <p role="alert" className="mobile-error">
              {error}
            </p>
          )}
          {status === 'checking' ? (
            <Loading />
          ) : recover ? (
            <form
              className="vault-form"
              onSubmit={(event) => {
                event.preventDefault();
                void unlock('restore');
              }}
            >
              <Field label="恢复密钥">
                <Textarea value={key} onChange={(event) => setKey(event.target.value)} required />
              </Field>
              <Field label="恢复口令（如有）">
                <Input
                  type="password"
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.target.value)}
                />
              </Field>
              <div className="mobile-inline-actions">
                <Button
                  disabled={busy}
                  onClick={() => {
                    setRecover(false);
                    setKey('');
                    setPassphrase('');
                  }}
                >
                  取消
                </Button>
                <Button variant="primary" type="submit" busy={busy} disabled={!key.trim()}>
                  选择备份
                </Button>
              </div>
            </form>
          ) : (
            <div className="mobile-inline-actions">
              <Button
                variant="primary"
                busy={busy}
                onClick={() => void unlock(status === 'choose' ? 'initialize' : 'retry')}
              >
                {status === 'choose' ? '创建数据库' : '重试'}
              </Button>
              <Button disabled={busy} onClick={() => setRecover(true)}>
                恢复备份
              </Button>
            </div>
          )}
        </>
      )}
    </main>
  );
}

const pluginsKey = ['mobile-plugins'];
type Section = 'home' | 'apps' | 'settings';
type Screen = { id: string; section: Section; order: number; page?: Page; revision?: number };
const homeScreen: Screen = { id: 'home', section: 'home', order: 0 };

function Shell() {
  const client = useQueryClient();
  const [section, setSection] = useState<Section>('home');
  const [panel, setPanel] = useState<SettingsSection | null>(null);
  const [menu, setMenu] = useState(false);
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
  const saved = useQuery({
    queryKey: [navigationKey],
    queryFn: () => getSetting<string>(navigationKey),
  });
  const inventory = useQuery({
    queryKey: pluginsKey,
    queryFn: async () => {
      const [plugins, contributions] = await Promise.all([
        call<InstalledPlugin[]>('plugin_list'),
        call<Contributions>('plugin_contributions'),
      ]);
      return { plugins, contributions };
    },
  });
  const installed = inventory.data?.plugins ?? [];
  const enabled = new Map(
    installed.filter((plugin) => plugin.enabled).map((plugin) => [plugin.id, plugin]),
  );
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
        isolated: !page.entrypoint && !!plugin.entrypoints.ui,
      })),
  );
  const widgetDefinitions = (inventory.data?.contributions.widgets ?? []).filter((widget) =>
    enabled.has(widget.pluginId),
  );
  const key = picked ?? saved.data;
  const page =
    pages.find((item) => item.key === key) ?? (key || section === 'apps' ? pages[0] : undefined);
  const prefs = preferences.data ?? {};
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
    applyUiAppearance(scheme, prefs.accentColor, appearanceReady.current && !reduced);
    appearanceReady.current = preferences.isSuccess;
  }, [scheme, prefs.accentColor, preferences.isSuccess, reduced]);

  useEffect(() => {
    if (!inventory.isSuccess || !saved.isSuccess) return;
    if (key && page?.key !== key) {
      if (page) persist(page.key);
      else {
        persist('');
        setMenu(false);
      }
    }
  }, [inventory.isSuccess, saved.isSuccess, key, page?.key, persist]);

  useEffect(() => {
    const backEvents = listen('mobile-back', () => back.current());
    const keyboardEvents = listen<boolean>('mobile-keyboard', ({ payload }) => {
      setKeyboardVisible(payload);
      if (payload) setMenu(false);
    });
    const events = [
      listen('plugins-changed', () => {
        void client.invalidateQueries({ queryKey: pluginsKey });
        setRevision((value) => value + 1);
      }),
      listen('data-changed', () => {
        void client.invalidateQueries({ queryKey: ['plugin-widget'] });
        void client.invalidateQueries({ queryKey: ['mobile-data'] });
      }),
      listen('backup-restored', () => {
        setPicked(undefined);
        void client.invalidateQueries();
      }),
      backEvents,
      keyboardEvents,
    ];
    void Promise.all([backEvents, keyboardEvents])
      .then(() => call('mobile_back_listener'))
      .catch((error: Error) => notify(error.message, 'error'));
    return () => {
      events.forEach((event) => {
        void event.then((remove) => remove()).catch(() => {});
      });
    };
  }, [client, notify]);

  function visit(to: 'home' | 'settings', target: SettingsSection | null = null) {
    setMenu(false);
    setSection(to);
    if (to === 'settings') setPanel(target);
  }

  function choose(item: Page) {
    setMenu(false);
    if (item.key !== key) persist(item.key);
    setSection('apps');
  }

  back.current = () => {
    if (menu) {
      setMenu(false);
      return;
    }
    const dialog = document.querySelector('.islune-dialog-backdrop:not([data-exiting="true"])');
    if (dialog) {
      (document.activeElement ?? dialog).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      return;
    }
    if (section === 'settings' && panel) {
      setPanel(null);
      return;
    }
    if (section !== 'home') {
      visit('home');
      return;
    }
    void call('mobile_finish').catch((error: Error) => notify(error.message, 'error'));
  };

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

  return (
    <div className="mobile-shell" data-keyboard-visible={keyboardVisible}>
      <div className="mobile-native-anchor" ref={nativeAnchor} aria-hidden="true" />
      <PageStage screen={screen} keep={homeScreen} reduced={reduced}>
        {(item, { active, moving, direction, vertical, outgoing }) => {
          if (item.section === 'home')
            return (
              <Dashboard
                definitions={widgetDefinitions}
                ready={inventory.isSuccess}
                notify={notify}
                manage={() => visit('settings', 'plugins')}
              />
            );
          if (item.section === 'settings')
            return (
              <Settings
                panel={panel}
                select={setPanel}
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
                  anchor={nativeAnchor}
                  dock={dock}
                  active={active}
                  moving={moving}
                  suspended={menu || pluginPrompt}
                  blocked={active && !!outgoing?.page?.isolated}
                  direction={direction}
                  vertical={vertical}
                  reduced={reduced}
                />
              ) : inventory.isPending ? (
                <PluginPageLoading />
              ) : (
                <div className="mobile-page mobile-empty">
                  <AppWindow size={28} />
                  <h1>应用</h1>
                  <QueryError error={inventory.error} retry={inventory.refetch} />
                  <p>从插件管理安装或启用一个带页面的插件。</p>
                  <Button variant="primary" onClick={() => visit('settings', 'plugins')}>
                    插件管理
                    <ArrowRight size={17} />
                  </Button>
                </div>
              )}
            </div>
          );
        }}
      </PageStage>
      <Navigation
        dock={dock}
        section={section}
        page={page}
        pages={pages}
        hidden={keyboardVisible}
        menu={menu && section === 'apps' && pages.length > 0}
        setMenu={setMenu}
        visit={visit}
        choose={choose}
        reduced={reduced}
        open={() => {
          if (section === 'apps' && pages.length) setMenu((open) => !open);
          else if (page ?? pages[0]) choose((page ?? pages[0])!);
          else setSection('apps');
        }}
      />
      <PluginDataPrompts notify={notify} onVisibilityChange={setPluginPrompt} />
      <ToastViewport aria-live="polite">
        {notice && (
          <Toast kind={notice.kind} onClose={() => setNotice(undefined)}>
            {notice.text}
          </Toast>
        )}
      </ToastViewport>
    </div>
  );
}
