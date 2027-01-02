import {
  open,
  save,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from '@tauri-apps/plugin-dialog';
import { call, type PluginInfo } from '../services/core';
import { useAppStore } from '../stores/app';
import { holidayCalendar } from './holidays';
import { isExchangeRateRequest, latestExchangeRates } from './exchange-rates';

const commandsWithPlugin = new Set(['database_request', 'service_request', 'attachment_read']);
const inputCommands = new Set(['attachment_import', 'markdown_import', 'file_import']);
const outputCommands = new Set(['markdown_export', 'file_export']);
const readableHostSettings = new Set(['general.preferences', 'ui.preferences']);
function isOwnSetting(space: unknown, key: unknown) {
  return (
    typeof space === 'string' &&
    /^[a-z][a-z0-9_]{1,31}$/.test(space) &&
    typeof key === 'string' &&
    key !== 'ui.developer.previewTransitions' &&
    ['draft.' + space, 'ui.' + space].some((prefix) => key.startsWith(prefix + '.'))
  );
}

/** A new binding owns its own chooser grants and notification handles. */
export function createSurfaceBridge(
  id: string,
  owner: () => PluginInfo | undefined,
  granted: (permission: string) => boolean,
  send: (input: unknown) => void,
  dialogs?: {
    open: (multiple: boolean, images: boolean) => Promise<string | string[] | null>;
    save: (name: string) => Promise<string | null>;
    openUrl: (url: unknown) => Promise<void>;
  },
) {
  let listening = true;
  const chosenInputs = new Map<string, number>();
  const chosenOutputs = new Map<string, number>();
  const notices = new Map<string, string>();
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
    const plugin = owner();
    if (!plugin) throw new Error('插件已停用');
    const namespace = plugin.manifest?.dbNamespace;
    if (command === 'plugin_invoke')
      return call(command, { id, entrypoint: args.entrypoint, payload: args.payload });
    if (
      command === 'dialog_open' ||
      command === 'dialog_save' ||
      inputCommands.has(command) ||
      outputCommands.has(command)
    ) {
      if (!granted('files.select')) throw new Error('未授权选择文件');
      if (
        (command === 'dialog_open' || command === 'dialog_save') &&
        (args.directory || args.recursive)
      )
        throw new Error('仅允许选择文件');
    }
    if (command === 'external_open' && !granted('links.open'))
      throw new Error('未授权打开外部链接');
    if (command === 'attachment_import_clipboard_image' && !granted('clipboard.image'))
      throw new Error('未授权读取剪贴板图片');
    if (
      command === 'notification_send' &&
      !granted('notifications.send') &&
      args.temporary !== true
    )
      throw new Error('未授权通知');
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
                  onPress: () => listening && send({ type: 'islune-notification-action', id: key }),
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
    if (command === 'dialog_open') {
      const extensions = Array.isArray(args.filters)
        ? args.filters.flatMap((filter) =>
            Array.isArray(filter?.extensions) ? filter.extensions : [],
          )
        : [];
      const images =
        extensions.length > 0 &&
        extensions.every(
          (extension) =>
            typeof extension === 'string' && /^(?:png|jpe?g|gif|webp)$/i.test(extension),
        );
      return allowPath(
        await (dialogs
          ? dialogs.open(args.multiple === true, images)
          : open(args as OpenDialogOptions)),
        chosenInputs,
      );
    }
    if (command === 'dialog_save')
      return allowPath(
        await (dialogs
          ? dialogs.save(typeof args.defaultPath === 'string' ? args.defaultPath : '')
          : save(args as SaveDialogOptions)),
        chosenOutputs,
      );
    if (command === 'service_request' && args.operation === 'holidays.china') {
      if (!granted('storage.own')) throw new Error('插件无权读取节假日安排');
      return holidayCalendar(args.payload);
    }
    if (isExchangeRateRequest(command, args)) {
      if (!granted('storage.own')) throw new Error('插件无权读取参考汇率');
      return latestExchangeRates();
    }
    if (commandsWithPlugin.has(command)) return call(command, { ...args, pluginId: id });
    if (command === 'resource_request') return call(command, { ...args, caller: id });
    if (command === 'plugin_settings_get' || command === 'plugin_settings_save') {
      return call(command, { ...args, id });
    }
    if (
      command === 'setting_get' &&
      ((granted('storage.own') && isOwnSetting(namespace, args.key)) ||
        readableHostSettings.has(String(args.key)))
    ) {
      return call(command, args);
    }
    if (command === 'setting_set' && granted('storage.own') && isOwnSetting(namespace, args.key))
      return call(command, args);
    if (command === 'external_open')
      return dialogs ? dialogs.openUrl(args.url) : call(command, { url: args.url });
    if (command === 'attachment_import_clipboard_image')
      return call(command, { ...args, pluginId: id });
    if (inputCommands.has(command) || outputCommands.has(command)) {
      requirePath(args.path, inputCommands.has(command) ? chosenInputs : chosenOutputs);
      return call(command, { ...args, pluginId: id });
    }
    throw new Error('插件请求了不支持的宿主接口');
  }

  return {
    invoke,
    dispose() {
      listening = false;
      for (const localId of notices.values()) useAppStore.getState().dismissToast(localId);
      chosenInputs.clear();
      chosenOutputs.clear();
      notices.clear();
    },
  };
}
