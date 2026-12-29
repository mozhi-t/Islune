import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Button,
  Dialog,
  DialogFooter,
  SettingGroup,
  SettingRow,
  Toggle,
  confirmDialog,
} from '@islune/ui';

interface Folder {
  id: string;
  name: string;
  notice: boolean;
  remote: boolean;
  remoteCount: number;
  remoteBytes: number;
  downloadAll: boolean | null;
  sync: 'local' | 'pending' | 'enabled' | 'denied' | 'paused';
  token: string;
}
type Decision = 'acknowledge' | 'approve' | 'deny' | 'pause' | 'downloadAll' | 'onDemand';
type Notify = (text: string, kind?: 'success' | 'error') => void;

const queryKey = ['plugin-data-folders'];
function useFolders() {
  return (
    useQuery({
      queryKey,
      queryFn: async () => (await invoke<Folder[]>('plugin_data_folders')) ?? [],
      enabled: isTauri(),
      retry: false,
    }).data ?? []
  );
}

function useDecision(notify: Notify) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ folder: { id, token }, decision }: { folder: Folder; decision: Decision }) =>
      invoke('plugin_data_decide', { id, token, decision }),
    onError: (error) => notify(error.message ?? '未能保存文件夹设置，请重试', 'error'),
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
}

function consent(folder: Folder) {
  return {
    title: '允许同步此文件夹？',
    description: `「${folder.name}」申请同步专属数据文件夹。允许后，本机文件会加密上传到你的存储源，修改和删除也会同步到其他设备。不同意仍可在本机使用。`,
    confirmLabel: '允许同步',
    cancelLabel: '不同意',
  };
}

function downloadSize(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let unit = 0;
  while (bytes >= 1000 && unit < units.length - 1) {
    bytes /= 1000;
    unit++;
  }
  return `${bytes.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}\u00a0${units[unit]}`;
}

const nameSegments = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
const maxDownloadNameLength = 14;

function downloadOwner(folder: Folder) {
  const name = folder.name.trim().replace(/\s+/g, ' ');
  if (!name || name.toLowerCase() === folder.id) return '该插件';
  const cutoff = [...nameSegments.segment(name)][maxDownloadNameLength];
  const label = cutoff ? name.slice(0, cutoff.index) + '…' : name;
  return `插件「${label}」`;
}

function askDownload(folder: Folder) {
  return {
    title: '在本机下载全部文件？',
    description: `${downloadOwner(folder)}的云端文件夹有 ${folder.remoteCount.toLocaleString('zh-CN')} 个文件，共 ${downloadSize(folder.remoteBytes)}。仅创建文件夹时，由插件按需下载。`,
    confirmLabel: '下载全部文件',
    cancelLabel: '仅创建文件夹',
  };
}

function needsChoice(folder: Folder) {
  return (
    folder.remote && folder.downloadAll === null && !['denied', 'paused'].includes(folder.sync)
  );
}

function watchVisibility(refresh: () => void) {
  document.addEventListener('visibilitychange', refresh);
  return () => document.removeEventListener('visibilitychange', refresh);
}

// Render outside plugin frames. Requests survive startup, a hidden window and
// restarts. Concurrent plugin requests are resolved one at a time.
export function PluginDataPrompts({
  notify,
  onVisibilityChange,
}: {
  notify: Notify;
  onVisibilityChange?: (open: boolean) => void;
}) {
  const folders = useFolders();
  const client = useQueryClient();
  const notices = useRef(new Map<string, string>());
  const visible = useSyncExternalStore(watchVisibility, () => !document.hidden);
  const action = useDecision(notify);
  useEffect(() => {
    if (!isTauri()) return;
    const refresh = () => {
      void client.invalidateQueries({ queryKey });
    };
    const listeners = ['plugin-data-changed', 'plugins-changed'].map((event) =>
      listen(event, refresh),
    );
    void Promise.all(listeners).then(refresh);
    return () => {
      for (const listener of listeners) void listener.then((dispose) => dispose());
    };
  }, [client]);

  useEffect(() => {
    // Keep the durable notice until a visible host can actually show it.
    if (!visible) return;
    for (const folder of folders) {
      if (!folder.notice) {
        notices.current.delete(folder.id);
        continue;
      }
      if (notices.current.get(folder.id) === folder.token) continue;
      if (!notices.current.has(folder.id)) {
        notify('「' + folder.name + '」已创建专属数据文件夹，用于保存文件和附件。');
      }
      notices.current.set(folder.id, folder.token);
      void invoke('plugin_data_decide', {
        id: folder.id,
        token: folder.token,
        decision: 'acknowledge',
      })
        .catch(() => undefined)
        .finally(() => client.invalidateQueries({ queryKey }));
    }
  }, [folders, client, notify, visible]);

  const folder = folders.find((item) => item.sync === 'pending' || needsChoice(item));
  useEffect(() => {
    onVisibilityChange?.(!!folder);
    return () => onVisibilityChange?.(false);
  }, [!!folder, onVisibilityChange]);
  if (!folder) return null;
  const enroll = folder.sync === 'pending';
  const busy = action.isPending && action.variables?.folder.token === folder.token;
  const copy = enroll ? consent(folder) : askDownload(folder);
  const decide = (yes: boolean) => {
    if (busy) return;
    const decision = enroll ? (yes ? 'approve' : 'deny') : yes ? 'downloadAll' : 'onDemand';
    action.mutate({ folder, decision });
  };
  return (
    <Dialog
      key={folder.token}
      open
      size="compact"
      title={copy.title}
      description={copy.description}
      dismissable={enroll && !busy}
      onOpenChange={(open) => {
        if (!open && enroll) decide(false);
      }}
    >
      {enroll && (
        <small className="muted" style={{ overflowWrap: 'anywhere' }}>
          {folder.id}
        </small>
      )}
      <DialogFooter>
        <Button autoFocus disabled={busy} onClick={() => decide(false)}>
          {copy.cancelLabel}
        </Button>
        <Button variant="primary" disabled={busy} onClick={() => decide(true)}>
          {copy.confirmLabel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

export function PluginDataControls({
  id,
  notify,
  disabled,
}: {
  id: string;
  notify: Notify;
  disabled?: boolean;
}) {
  const folder = useFolders().find((item) => item.id === id);
  const action = useDecision(notify);
  if (!folder || (!folder.remote && folder.sync === 'local')) return null;
  const sync = folder.sync === 'enabled';
  const paused = folder.sync === 'denied' || folder.sync === 'paused';
  return (
    <SettingGroup title="专属数据文件夹">
      <SettingRow
        title="同步本机文件"
        description={
          sync
            ? '关闭后暂停本机同步，保留本机和云端的文件。'
            : '开启后，文件和附件将随本机更改一起上传。'
        }
      >
        <Toggle
          checked={sync}
          disabled={disabled || action.isPending}
          onChange={async (next) => {
            if (next && !(await confirmDialog({ ...consent(folder), items: [folder.id] }))) return;
            action.mutate({ folder, decision: next ? 'approve' : 'pause' });
          }}
        />
      </SettingRow>
      {folder.remote && !paused && folder.downloadAll !== null && (
        <SettingRow
          title="自动下载全部文件"
          description="关闭后由插件按需下载。已下载的文件会保留。"
        >
          <Toggle
            checked={folder.downloadAll}
            disabled={disabled || action.isPending}
            onChange={(next) =>
              action.mutate({ folder, decision: next ? 'downloadAll' : 'onDemand' })
            }
          />
        </SettingRow>
      )}
    </SettingGroup>
  );
}
