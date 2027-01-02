import type { QueryClient } from '@tanstack/react-query';
import { listen } from '@tauri-apps/api/event';
import { createSurfaceBridge } from '../../desktop/src/plugin-system/capabilities';
import { registerSave } from '../../desktop/src/services/autosave';
import { call, localId, type InstalledPlugin, type PluginPage } from './api';

type Message = Record<string, unknown>;
type Packet = { session: string; message: Message };
type Pending = { finish: (result: boolean) => void; fail: (error: Error) => void };
type Surface = { back: () => Promise<boolean>; resume: () => void; dispose: () => void };
const pages = new Map<string, Surface>();
let foreground: string | undefined;

export function setSurfaceActive(session: string, active: boolean) {
  if (!active) {
    if (foreground === session) foreground = undefined;
    return;
  }
  if (foreground === session) return;
  foreground = session;
  pages.get(session)?.resume();
}

export const pluginBack = () =>
  (foreground && pages.get(foreground)?.back()) || Promise.resolve(false);

function sendTheme(send: (value: unknown) => void) {
  const root = document.documentElement;
  send({
    type: 'islune-plugin-theme',
    theme: root.dataset.theme || 'light',
    reduced: root.classList.contains('reduce-motion'),
    contrast: root.classList.contains('high-contrast'),
    accent: root.style.getPropertyValue('--accent-target'),
    foreground: root.style.getPropertyValue('--accent-foreground'),
    coloredAccent: root.hasAttribute('data-colored-accent'),
  });
}

function watchTheme(send: () => void) {
  const observer = new MutationObserver(send);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme', 'data-colored-accent', 'style'],
  });
  return () => observer.disconnect();
}

export function connectStandalone(session: string) {
  const send = (message: unknown) => call<boolean>('mobile_surface_send', { session, message });
  const theme = () => sendTheme((message) => void send(message).catch(() => {}));
  const stop = watchTheme(theme);
  const surface: Surface = {
    back: () => send({ type: 'islune-mobile-back' }),
    resume: theme,
    dispose() {
      if (pages.get(session) === surface) pages.delete(session);
      stop();
    },
  };
  pages.set(session, surface);
  theme();
  return surface.dispose;
}

export async function connectSurface(
  client: QueryClient,
  page: Pick<PluginPage, 'pluginId' | 'settings' | 'takeCommand' | 'payload'>,
  session: string,
  ready: () => void,
  close: () => void,
  route: (value: string) => void,
  widget?: { update?: (settings: Message) => void },
) {
  const pluginId = page.pluginId;
  const owner = () =>
    client
      .getQueryData<{ plugins: InstalledPlugin[] }>(['mobile-plugins'])
      ?.plugins.find((item) => item.id === pluginId && item.enabled);
  const send = (message: unknown) => {
    if (!disposed) void call('mobile_surface_send', { session, message }).catch(() => {});
  };
  let disposed = false;
  const visible = () => !!widget || foreground === session;
  let dirty = false;
  let active = false;
  let supportsFlush = false;
  const pending = new Map<string, Pending>();
  const bridge = createSurfaceBridge(
    pluginId,
    owner,
    (key) => !!owner()?.grantedPermissions.includes(key),
    send,
    {
      open: (multiple, images) =>
        call<string | string[] | null>('mobile_document', { pluginId, session, multiple, images }),
      save: (name) => call<string | null>('mobile_document', { pluginId, session, name }),
      openUrl: (url) => call('external_open', { pluginId, url }),
    },
  );
  function request(type: 'flush' | 'back') {
    const id = localId();
    return new Promise<boolean>((resolve, reject) => {
      const timer = window.setTimeout(
        () => {
          pending.delete(type + id);
          if (type === 'back') resolve(false);
          else reject(new Error('等待插件保存超时，请重试'));
        },
        type === 'back' ? 750 : 5000,
      );
      pending.set(type + id, {
        finish(value) {
          clearTimeout(timer);
          resolve(value);
        },
        fail(error) {
          clearTimeout(timer);
          reject(error);
        },
      });
      send({ type: type === 'flush' ? 'islune-plugin-flush' : 'islune-mobile-back', id });
    });
  }
  const theme = () => {
    if (visible()) sendTheme(send);
  };
  let launched = false;
  function launch() {
    if (!active || !visible() || launched || widget || page.settings) return;
    launched = true;
    const command = page.takeCommand?.();
    if (command || page.payload !== undefined)
      send({ type: 'islune-plugin-launch', command, payload: page.payload });
  }
  const unlisten = await listen<Packet>('mobile-surface', ({ payload }) => {
    if (disposed || payload.session !== session) return;
    const input = payload.message;
    if (!input || typeof input !== 'object') return;
    const { type, id, args, command } = input;
    if (type === 'islune-plugin-ready') {
      supportsFlush = input.supportsFlush === true;
      active = true;
      theme();
      ready();
      // A launch command comes only from the main UI after invoking a
      // registered command. An ordinary resource link cannot trigger one.
      launch();
    } else if (
      !visible() &&
      type !== 'islune-plugin-flushed' &&
      type !== 'islune-mobile-back-result'
    ) {
      if (type === 'islune-plugin-request' && typeof id === 'string') {
        send({
          type: 'islune-plugin-response',
          id,
          ok: false,
          error: { code: 'INACTIVE', message: '插件页面已在后台暂停' },
        });
        dirty = true;
      }
    } else if (type === 'islune-plugin-settings-close' && page.settings) {
      close();
    } else if (type === 'islune-plugin-widget-settings' && widget?.update) {
      const settings = input.settings;
      if (
        settings &&
        typeof settings === 'object' &&
        !Array.isArray(settings) &&
        JSON.stringify(settings).length <= 16384
      ) {
        widget.update(settings as Message);
      }
    } else if (
      type === 'islune-plugin-route' &&
      typeof input.route === 'string' &&
      input.route.length <= 2048
    ) {
      route(input.route);
    } else if (
      (type === 'islune-plugin-flushed' || type === 'islune-mobile-back-result') &&
      typeof id === 'string'
    ) {
      const key = (type === 'islune-plugin-flushed' ? 'flush' : 'back') + id;
      const wait = pending.get(key);
      pending.delete(key);
      if (input.failed) wait?.fail(new Error('插件更改尚未保存'));
      else wait?.finish(input.handled === true);
    } else if (
      type === 'islune-plugin-request' &&
      typeof command === 'string' &&
      typeof id === 'string'
    ) {
      const respond = (fields: Message) => send({ type: 'islune-plugin-response', id, ...fields });
      void bridge.invoke(command, args && typeof args === 'object' ? (args as Message) : {}).then(
        (value) => respond({ ok: true, value }),
        (error: Error & { code?: string }) =>
          respond({ ok: false, error: { message: error.message, code: error.code } }),
      );
    }
  });
  const unregister = widget
    ? undefined
    : registerSave('mobile-surface:' + session, async () => {
        if (active && visible() && supportsFlush && !disposed) await request('flush');
      });
  const stopTheme = watchTheme(theme);
  let refresh = 0;
  const listeners = ['plugin-preferences-changed', 'data-changed', 'plugin-data-changed'].map(
    (event) =>
      listen(event, () => {
        if (!active || disposed) return;
        clearTimeout(refresh);
        dirty = true;
        if (visible()) refresh = window.setTimeout(update, 100);
      }),
  );
  function update() {
    if (!dirty || !visible() || disposed) return;
    dirty = false;
    send({ type: 'islune-plugin-refresh' });
  }
  const surface: Surface = {
    resume() {
      theme();
      launch();
      update();
    },
    back: () => (active ? request('back') : Promise.resolve(false)),
    dispose() {
      disposed = true;
      if (pages.get(session) === surface) pages.delete(session);
      unregister?.();
      unlisten();
      stopTheme();
      clearTimeout(refresh);
      for (const listener of listeners) void listener.then((remove) => remove()).catch(() => {});
      for (const wait of pending.values()) wait.fail(new Error('插件页面已关闭，无法确认保存结果'));
      pending.clear();
      bridge.dispose();
    },
  };
  if (!widget) pages.set(session, surface);
  return surface.dispose;
}
