import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import {
  open,
  save,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from '@tauri-apps/plugin-dialog';
import { Button, Empty, PageLoading } from '@islune/ui';
import { call, type PluginInfo } from '../../services/core';
import { flushSave, registerSave } from '../../services/autosave';
import { useAppStore } from '../../stores/app';
import type { PluginStartupData } from './plugin-startup-data';

const spaces = ['notes', 'task-list', 'fragments', 'subscriptions', 'whiteboard'];
const ownPrefixes: Record<string, string[]> = {
  'official.notes': ['draft.notes.', 'ui.notes.'],
  'official.task-list': ['draft.task-list'],
  'official.fragments': ['draft.fragments.'],
  'official.subscriptions': ['draft.subscriptions.'],
  'official.whiteboard': ['draft.whiteboard.', 'ui.whiteboard.'],
};
const commandsWithPlugin = new Set(['database_request', 'service_request', 'attachment_read']);
const inputCommands = new Set(['attachment_import', 'note_import', 'file_import']);
const outputCommands = new Set(['note_export', 'file_export']);
const readableHostSettings = new Set(['general.preferences', 'ui.preferences']);
const preloadDatabaseReads = new Set(['select', 'count', 'fragments.list', 'fragments.tagTree']);
const frameTitle: Record<string, string> = {
  'official.notes': '笔记',
  'official.task-list': '任务清单',
  'official.fragments': '碎片笔记',
  'official.subscriptions': '订阅与开销',
  'official.whiteboard': '白板',
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isOwnSetting(id: string, key: unknown) {
  return (
    typeof key === 'string' &&
    ((id === 'official.notes' && key === 'ui.recentNotes') ||
      ownPrefixes[id]?.some((prefix) =>
        prefix.endsWith('.') ? key.startsWith(prefix) : key === prefix,
      ))
  );
}

function allowedRoute(route: unknown): route is string {
  return (
    typeof route === 'string' &&
    route.length < 2048 &&
    spaces.includes(route.split(/[?#]/, 1)[0].slice(1)) &&
    route.startsWith('/')
  );
}

function isPreloadRead(command: string, args: Record<string, unknown>) {
  const { operation } = args;
  return (
    command === 'setting_get' ||
    command === 'plugin_settings_get' ||
    (command === 'database_request' &&
      typeof operation === 'string' &&
      preloadDatabaseReads.has(operation)) ||
    ((command === 'service_request' || command === 'resource_request') &&
      operation === 'resources.query')
  );
}

function isWidgetRead(command: string, args: Record<string, unknown>) {
  return (
    isPreloadRead(command, args) ||
    (command === 'service_request' &&
      (args.operation === 'taskList.list' ||
        args.operation === 'taskList.completedCount' ||
        args.operation === 'attachments.read')) ||
    command === 'attachment_read'
  );
}

export function packagedOfficialUi(plugin: PluginInfo | undefined) {
  const entry = record(plugin?.manifest?.entrypoints).ui;
  return typeof entry === 'string' && /^ui\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.html$/.test(entry)
    ? entry
    : undefined;
}

interface WidgetView {
  instanceId: string;
  widgetId: string;
  pluginId: string;
  settings: Record<string, unknown>;
}

export function OfficialPluginSurface({
  id,
  entry,
  version,
  widget,
  backgroundWidget = false,
  startingWidget = false,
  configureWidget,
  onWidgetSettings,
  onWidgetMenu,
  onStartupReady,
  preloadRoute,
  preloadForIntent = false,
  retainedRoute,
  onPreloadComplete,
  startupData,
  pageKey,
}: {
  id: string;
  entry: string;
  version: string;
  widget?: WidgetView;
  backgroundWidget?: boolean;
  startingWidget?: boolean;
  configureWidget?: boolean;
  onWidgetSettings?: (settings: Record<string, unknown>) => void;
  onWidgetMenu?: (x: number, y: number) => void;
  onStartupReady?: () => void;
  preloadRoute?: string;
  preloadForIntent?: boolean;
  retainedRoute?: string;
  onPreloadComplete?: () => void;
  startupData?: PluginStartupData;
  pageKey?: string;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const navigateHost = useRef(navigate);
  navigateHost.current = navigate;
  const iframe = useRef<HTMLIFrameElement>(null);
  const preloading = preloadRoute !== undefined;
  const retained = retainedRoute !== undefined;
  const background = preloading || retained;
  const current = widget
    ? '/'
    : (preloadRoute ?? retainedRoute ?? location.pathname + location.search + location.hash);
  const inactiveWidget = useRef(backgroundWidget);
  inactiveWidget.current = backgroundWidget;
  const starting = useRef(startingWidget);
  starting.current = startingWidget;
  const [pendingReads, setPendingReads] = useState(0);
  const hidden = useRef(background);
  hidden.current = background;
  const preview = useRef({ preloading, intent: preloadForIntent });
  preview.current = { preloading, intent: preloadForIntent };
  const finishPreload = useRef(onPreloadComplete);
  finishPreload.current = onPreloadComplete;
  const needsRefresh = useRef(false);
  const route = useRef(current);
  route.current = current;
  const routeInside = useRef(current);
  const initial = useRef(current);
  // Layout changes must preserve the iframe document and its in-progress input.
  const widgetPayload = widget && {
    instanceId: widget.instanceId,
    widgetId: widget.widgetId,
    pluginId: widget.pluginId,
    settings: widget.settings,
  };
  const initialWidget = useRef(widgetPayload);
  const widgetSettingsCallback = useRef(onWidgetSettings);
  widgetSettingsCallback.current = onWidgetSettings;
  const widgetMenu = useRef(onWidgetMenu);
  widgetMenu.current = onWidgetMenu;
  const theme = useAppStore((state) => state.theme);
  const currentTheme = useRef(theme);
  currentTheme.current = theme;
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [timedOut, setTimedOut] = useState(false);
  const wasPreloading = useRef(preloading);
  const resumeDeferred = useRef<() => void>(undefined);
  useEffect(() => {
    if (!background && (ready || timedOut)) onStartupReady?.();
  }, [background, ready, timedOut, onStartupReady]);
  const origin = /^Win/.test(navigator.platform)
    ? 'http://islune-official.' + id + '.localhost'
    : 'islune-official://' + id;
  const url =
    origin +
    '/' +
    entry.slice(3) +
    '?route=' +
    encodeURIComponent(initial.current) +
    '&version=' +
    encodeURIComponent(version) +
    '&attempt=' +
    attempt.toString() +
    (widget
      ? '&widget=' +
        encodeURIComponent(JSON.stringify(configureWidget ? initialWidget.current : widgetPayload))
      : '') +
    (configureWidget ? '&configureWidget=true' : '');

  useEffect(() => {
    if (preloading || ready) return;
    const timer = window.setTimeout(() => setTimedOut(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [preloading, ready, attempt]);

  useEffect(() => {
    if (!preloading) return;
    const timer = window.setTimeout(() => finishPreload.current?.(), 8_000);
    return () => window.clearTimeout(timer);
  }, [preloading]);

  useEffect(() => {
    if (!retained) return;
    if (pageKey) startupData?.discard(pageKey);
    if (ready) void flushSave('plugin-frame:' + id).catch(console.error);
  }, [id, pageKey, ready, retained, startupData]);

  useEffect(() => {
    let listening = true;
    let preloadReads = 0;
    let preloadReadsInFlight = 0;
    let preloadReady = false;
    let quietTimer: number | undefined;
    const deferred: (() => void)[] = [];
    const chosenInputs = new Map<string, number>();
    const chosenOutputs = new Map<string, number>();
    const notices = new Map<string, string>();
    const flushes = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
    const allowedOrigin = (event: MessageEvent) =>
      event.origin === origin || (origin.startsWith('islune-official:') && event.origin === 'null');

    function send(message: unknown) {
      iframe.current?.contentWindow?.postMessage(
        message,
        origin.startsWith('http:') ? origin : '*',
      );
    }

    function checkPreloadComplete() {
      window.clearTimeout(quietTimer);
      if (
        listening &&
        preview.current.preloading &&
        !preview.current.intent &&
        preloadReady &&
        preloadReadsInFlight === 0
      ) {
        quietTimer = window.setTimeout(() => finishPreload.current?.(), 250);
      }
    }

    function allowPath(value: string | string[] | null, grants: Map<string, number>) {
      if (grants.size >= 64) grants.clear();
      for (const path of typeof value === 'string' ? [value] : (value ?? [])) {
        grants.set(path, Date.now() + 5 * 60_000);
      }
      return value;
    }

    function requirePath(path: unknown, grants: Map<string, number>) {
      if (typeof path !== 'string' || (grants.get(path) ?? 0) < Date.now()) {
        throw new Error('请先通过文件选择器选择此文件');
      }
      grants.delete(path);
    }

    async function invoke(command: string, args: Record<string, unknown>) {
      if (command === 'notification_send') {
        if (typeof args.id !== 'string' || typeof args.title !== 'string')
          throw new Error('通知内容不正确');
        const key = args.id;
        const label = typeof args.action === 'string' ? args.action.slice(0, 30) : undefined;
        const localId = useAppStore
          .getState()
          .notify(
            args.title,
            args.kind === 'error' ? 'error' : args.kind === 'info' ? 'info' : 'success',
            {
              pluginId: id,
              description: typeof args.description === 'string' ? args.description : undefined,
              temporary: args.temporary !== false,
              priority: typeof args.priority === 'number' ? args.priority : undefined,
              duration:
                typeof args.duration === 'number'
                  ? Math.min(30000, Math.max(1500, args.duration))
                  : 5000,
              action: label
                ? {
                    label,
                    onPress: () =>
                      listening && send({ type: 'islune-notification-action', id: key }),
                  }
                : undefined,
              onClose: () => {
                notices.delete(key);
                if (listening) send({ type: 'islune-notification-close', id: key });
              },
            },
          );
        notices.set(key, localId);
        return;
      }
      if (command === 'notification_update') {
        const localId = notices.get(String(args.id));
        if (localId && typeof args.action === 'string')
          useAppStore.getState().updateToast(localId, {
            action: {
              label: args.action.slice(0, 30),
              disabled: args.disabled === true,
              onPress: () => listening && send({ type: 'islune-notification-action', id: args.id }),
            },
          });
        return;
      }
      if (command === 'dialog_open')
        return allowPath(await open(args as OpenDialogOptions), chosenInputs);
      if (command === 'dialog_save')
        return allowPath(await save(args as SaveDialogOptions), chosenOutputs);
      if (commandsWithPlugin.has(command)) return call(command, { ...args, pluginId: id });
      if (command === 'resource_request') return call(command, { ...args, caller: id });
      if (command === 'plugin_settings_get' || command === 'plugin_settings_save') {
        return call(command, { ...args, id });
      }
      if (
        command === 'setting_get' &&
        (isOwnSetting(id, args.key) || readableHostSettings.has(String(args.key)))
      ) {
        return call(command, args);
      }
      if (command === 'setting_set' && isOwnSetting(id, args.key)) return call(command, args);
      if (command === 'external_open') return call(command, { url: args.url });
      if (command === 'note_import_clipboard_image' && id === 'official.notes')
        return call(command, args);
      if (inputCommands.has(command) || outputCommands.has(command)) {
        if (command.startsWith('note_') && id !== 'official.notes')
          throw new Error('插件没有笔记文件访问权限');
        requirePath(args.path, inputCommands.has(command) ? chosenInputs : chosenOutputs);
        return call(command, command === 'attachment_import' ? { ...args, pluginId: id } : args);
      }
      throw new Error('插件请求了不支持的宿主接口');
    }

    function receive(event: MessageEvent) {
      if (event.source !== iframe.current?.contentWindow || !allowedOrigin(event)) return;
      const input = record(event.data);
      if (input.type === 'islune-widget-menu' && !inactiveWidget.current && widgetMenu.current) {
        const bounds = iframe.current?.getBoundingClientRect();
        if (
          bounds &&
          typeof input.x === 'number' &&
          typeof input.y === 'number' &&
          input.x >= 0 &&
          input.y >= 0 &&
          input.x <= bounds.width &&
          input.y <= bounds.height
        ) {
          widgetMenu.current(bounds.left + input.x, bounds.top + input.y);
        }
      }
      if (input.type === 'islune-plugin-ready') {
        setReady(true);
        setTimedOut(false);
        send({ type: 'islune-plugin-theme', theme: currentTheme.current });
        if (preview.current.preloading) {
          preloadReady = true;
          checkPreloadComplete();
        }
      }
      if (input.type === 'islune-plugin-route' && allowedRoute(input.route)) {
        routeInside.current = input.route;
        if (!hidden.current && !inactiveWidget.current && input.route !== route.current)
          void navigateHost.current(input.route, { replace: input.replace === true });
      }
      if (input.type === 'islune-plugin-widget-settings' && configureWidget) {
        widgetSettingsCallback.current?.(record(input.settings));
      }
      if (input.type === 'islune-plugin-flushed' && typeof input.id === 'string') {
        const flush = flushes.get(input.id);
        flushes.delete(input.id);
        if (input.failed) flush?.reject(new Error('插件更改尚未保存'));
        else flush?.resolve();
      }
      if (
        input.type === 'islune-plugin-request' &&
        typeof input.command === 'string' &&
        typeof input.id === 'string'
      ) {
        const args = record(input.args);
        const command = input.command;
        const message = (value: Record<string, unknown>) =>
          listening &&
          send({
            type: 'islune-plugin-response',
            id: input.id,
            ...value,
          });
        const readable = isPreloadRead(command, args);
        if (inactiveWidget.current && !isWidgetRead(command, args)) {
          message({ ok: false, error: { message: '后台小组件只能读取数据' } });
          return;
        }
        const { preloading, intent } = preview.current;
        if (preloading && (!readable || preloadReads >= 24 || preloadReadsInFlight >= 6)) {
          // An intent preview can continue its normal startup once the user opens it.
          if (intent && deferred.length < 6) deferred.push(() => runRequest(false));
          else {
            message({ ok: false, error: { message: '预加载期间暂不执行此请求' } });
            if (intent) finishPreload.current?.();
          }
          return;
        }
        runRequest(preloading);

        function runRequest(speculative: boolean) {
          const startupRead = starting.current && isWidgetRead(command, args);
          if (startupRead) setPendingReads((count) => count + 1);
          if (speculative) {
            preloadReads += 1;
            preloadReadsInFlight += 1;
            checkPreloadComplete();
          }
          const revision = startupData?.revision();
          const cached =
            readable && pageKey
              ? startupData?.read(pageKey, command, args, !speculative)
              : undefined;
          const result = cached === undefined ? invoke(command, args) : Promise.resolve(cached);
          void result
            .then(
              (value) => {
                if (
                  listening &&
                  speculative &&
                  preview.current.preloading &&
                  pageKey &&
                  revision !== undefined &&
                  cached === undefined
                ) {
                  startupData?.store(pageKey, command, args, value, revision);
                }
                message({ ok: true, value });
              },
              (error: Error & { code?: string }) => {
                message({ ok: false, error: { message: error.message, code: error.code } });
                if (listening && speculative && preview.current.preloading && intent) {
                  finishPreload.current?.();
                }
              },
            )
            .finally(() => {
              if (startupRead) setPendingReads((count) => count - 1);
              if (!speculative) return;
              preloadReadsInFlight -= 1;
              checkPreloadComplete();
            });
        }
      }
    }

    resumeDeferred.current = () => {
      for (const request of deferred.splice(0)) request();
    };
    window.addEventListener('message', receive);
    const listeners = isTauri()
      ? ['plugin-preferences-changed', 'data-changed'].map((event) =>
          listen(event, () => {
            if (hidden.current) needsRefresh.current = true;
            else send({ type: 'islune-plugin-refresh' });
          }).catch(() => undefined),
        )
      : [];
    const unregister = widget
      ? () => {}
      : registerSave('plugin-frame:' + id, () => {
          const requestId = crypto.randomUUID();
          return new Promise<void>((resolve, reject) => {
            if (preview.current.preloading || !iframe.current?.contentWindow) {
              resolve();
              return;
            }
            const timeout = window.setTimeout(() => {
              flushes.delete(requestId);
              reject(new Error('等待插件保存超时'));
            }, 5000);
            flushes.set(requestId, {
              resolve: () => {
                window.clearTimeout(timeout);
                resolve();
              },
              reject: (error) => {
                window.clearTimeout(timeout);
                reject(error);
              },
            });
            send({ type: 'islune-plugin-flush', id: requestId });
          });
        });
    return () => {
      listening = false;
      for (const localId of notices.values()) useAppStore.getState().dismissToast(localId);
      resumeDeferred.current = undefined;
      deferred.length = 0;
      window.clearTimeout(quietTimer);
      window.removeEventListener('message', receive);
      unregister();
      for (const pending of flushes.values()) pending.resolve();
      for (const listener of listeners) void listener.then((stop) => stop?.()).catch(() => {});
    };
  }, [id, origin, widget?.instanceId, configureWidget, attempt, pageKey, startupData]);

  useEffect(() => {
    if (wasPreloading.current && !preloading) {
      if (pageKey) startupData?.discard(pageKey);
      resumeDeferred.current?.();
    }
    wasPreloading.current = preloading;
  }, [pageKey, preloading, startupData]);

  useEffect(() => {
    if (!ready || background) return;
    if (routeInside.current !== current) {
      routeInside.current = current;
      iframe.current?.contentWindow?.postMessage(
        { type: 'islune-plugin-navigate', route: current },
        origin.startsWith('http:') ? origin : '*',
      );
    }
    iframe.current?.contentWindow?.postMessage(
      { type: 'islune-plugin-theme', theme },
      origin.startsWith('http:') ? origin : '*',
    );
    if (needsRefresh.current) {
      needsRefresh.current = false;
      iframe.current?.contentWindow?.postMessage(
        { type: 'islune-plugin-refresh' },
        origin.startsWith('http:') ? origin : '*',
      );
    }
  }, [current, ready, background, theme, origin]);

  return (
    <div
      className="official-plugin-surface"
      aria-busy={(!ready && !timedOut) || pendingReads > 0}
      data-settings={Boolean(configureWidget)}
      hidden={background}
    >
      {!background &&
        !ready &&
        (timedOut ? (
          <Empty
            title="插件页面加载失败"
            action={
              <Button
                onClick={() => {
                  setTimedOut(false);
                  initial.current = route.current;
                  setAttempt((old) => old + 1);
                }}
              >
                重试
              </Button>
            }
          />
        ) : (
          <PageLoading size={widget || configureWidget ? 48 : undefined} />
        ))}
      {/* Dispatch form events inside official plugins. The protocol CSP still blocks form navigation. */}
      <iframe
        ref={iframe}
        title={widget ? widget.widgetId : (frameTitle[id] ?? id)}
        src={url}
        sandbox="allow-scripts allow-same-origin allow-forms"
        allow="clipboard-read; clipboard-write"
        className="official-plugin-frame"
        data-ready={ready}
      />
    </div>
  );
}
