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
import { Button, Empty, Loading } from '@islune/ui';
import { call, type PluginInfo } from '../../services/core';
import { registerSave } from '../../services/autosave';
import { useAppStore } from '../../stores/app';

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
  configureWidget,
  pluginSettings,
  onSettingsClose,
  onWidgetSettings,
}: {
  id: string;
  entry: string;
  version: string;
  widget?: WidgetView;
  configureWidget?: boolean;
  pluginSettings?: { plugin: PluginInfo; title: string };
  onSettingsClose?: () => void;
  onWidgetSettings?: (settings: Record<string, unknown>) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const iframe = useRef<HTMLIFrameElement>(null);
  const current = location.pathname + location.search + location.hash;
  const route = useRef(current);
  route.current = current;
  const routeInside = useRef(current);
  const initial = useRef(current);
  const initialWidget = useRef(widget);
  const callbacks = useRef({ onSettingsClose, onWidgetSettings });
  callbacks.current = { onSettingsClose, onWidgetSettings };
  const theme = useAppStore((state) => state.theme);
  const currentTheme = useRef(theme);
  currentTheme.current = theme;
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [timedOut, setTimedOut] = useState(false);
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
        encodeURIComponent(JSON.stringify(configureWidget ? initialWidget.current : widget))
      : '') +
    (configureWidget ? '&configureWidget=true' : '') +
    (pluginSettings ? '&settings=' + encodeURIComponent(JSON.stringify(pluginSettings)) : '');

  useEffect(() => {
    if (ready) return;
    const timer = window.setTimeout(() => setTimedOut(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [ready, attempt]);

  useEffect(() => {
    const chosenInputs = new Map<string, number>();
    const chosenOutputs = new Map<string, number>();
    const flushes = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
    const allowedOrigin = (event: MessageEvent) =>
      event.origin === origin || (origin.startsWith('islune-official:') && event.origin === 'null');

    function send(message: unknown) {
      iframe.current?.contentWindow?.postMessage(
        message,
        origin.startsWith('http:') ? origin : '*',
      );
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
      if (input.type === 'islune-plugin-ready') {
        setReady(true);
        setTimedOut(false);
        send({ type: 'islune-plugin-theme', theme: currentTheme.current });
      }
      if (input.type === 'islune-plugin-route' && allowedRoute(input.route)) {
        routeInside.current = input.route;
        if (input.route !== route.current)
          void navigate(input.route, { replace: input.replace === true });
      }
      if (input.type === 'islune-plugin-settings-close' && pluginSettings)
        callbacks.current.onSettingsClose?.();
      if (input.type === 'islune-plugin-widget-settings' && configureWidget) {
        callbacks.current.onWidgetSettings?.(record(input.settings));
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
        const message = (value: Record<string, unknown>) =>
          send({
            type: 'islune-plugin-response',
            id: input.id,
            ...value,
          });
        void invoke(input.command, record(input.args)).then(
          (value) => message({ ok: true, value }),
          (error: Error & { code?: string }) =>
            message({ ok: false, error: { message: error.message, code: error.code } }),
        );
      }
    }

    window.addEventListener('message', receive);
    const listeners = isTauri()
      ? ['plugin-preferences-changed', 'data-changed'].map((event) =>
          listen(event, () => send({ type: 'islune-plugin-refresh' })),
        )
      : [];
    const unregister =
      widget || pluginSettings
        ? () => {}
        : registerSave('plugin-frame:' + id, () => {
            const requestId = crypto.randomUUID();
            return new Promise<void>((resolve, reject) => {
              if (!iframe.current?.contentWindow) {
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
      window.removeEventListener('message', receive);
      unregister();
      for (const pending of flushes.values()) pending.resolve();
      for (const listener of listeners) void listener.then((stop) => stop()).catch(() => {});
    };
  }, [id, navigate, origin, widget?.instanceId, configureWidget, Boolean(pluginSettings)]);

  useEffect(() => {
    if (!ready) return;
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
  }, [current, ready, theme, origin]);

  return (
    <div
      className="official-plugin-surface"
      data-settings={Boolean(pluginSettings || configureWidget)}
    >
      {!ready &&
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
          <Loading />
        ))}
      <iframe
        ref={iframe}
        title={widget ? widget.widgetId : (frameTitle[id] ?? id)}
        src={url}
        onLoad={() => setTimedOut(false)}
        sandbox="allow-scripts allow-same-origin"
        allow="clipboard-read; clipboard-write"
        className="official-plugin-frame"
        data-ready={ready}
      />
    </div>
  );
}
