import { lazy, Suspense, useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { MonitorUp, ScanLine } from 'lucide-react';
import { Button, Dialog, SettingRow, Toggle } from '@islune/ui';
import { call } from '../../services/core';
import { JoinDialog } from './JoinDialog';
import type { LocalData } from './protocol';

const ShareDialog = lazy(() =>
  import('./ShareDialog').then((module) => ({ default: module.ShareDialog })),
);
const PreviewSync = lazy(() =>
  import('../../pages/settings/StorageVerification').then((module) => ({
    default: module.StorageVerification,
  })),
);

export function SyncClone({
  canShare = false,
  mode,
  onClose,
}: {
  canShare?: boolean;
  mode: 'live' | 'developer' | 'preview';
  onClose: () => void;
}) {
  const [role, setRole] = useState<'source' | 'target'>();
  const [preview, setPreview] = useState(mode === 'preview' || (mode === 'developer' && !canShare));
  const [choice, setChoice] = useState<LocalData>();
  if (choice)
    return (
      <Suspense>
        <PreviewSync preview={{ clone: choice }} onClose={onClose} />
      </Suspense>
    );
  if (role === 'source')
    return (
      <Suspense>
        <ShareDialog preview={preview} onClose={onClose} />
      </Suspense>
    );
  if (role === 'target')
    return <JoinDialog onPreviewSync={preview ? setChoice : undefined} onClose={onClose} />;
  return (
    <Dialog
      open
      title={preview ? '克隆同步配置（预演）' : '克隆同步配置'}
      closeButtonVariant="outline"
      description={
        preview
          ? '选择要体验的设备。预演使用演示数据，不会连接存储源或修改本地数据。'
          : '请选择当前设备的身份。连接时，两台设备都需要保持在线。'
      }
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <div className="clone-roles">
        <Button
          className="clone-role"
          variant="outline"
          disabled={!preview && !canShare}
          onClick={() => setRole('source')}
        >
          <MonitorUp size={40} strokeWidth={1.55} aria-hidden />
          <strong>我是源设备</strong>
          <span>
            {preview
              ? '查看演示二维码，模拟授权'
              : canShare
                ? '生成链接和二维码，授权新设备'
                : '请先配置并验证存储源'}
          </span>
        </Button>
        <Button className="clone-role" variant="outline" onClick={() => setRole('target')}>
          <ScanLine size={40} strokeWidth={1.55} aria-hidden />
          <strong>我是新设备</strong>
          <span>{preview ? '使用演示链接，体验首次同步' : '粘贴链接或扫码，加入已有同步'}</span>
        </Button>
      </div>
      {mode === 'developer' && (
        <SettingRow title="预演模式">
          <Toggle checked={preview} onChange={setPreview} />
        </SettingRow>
      )}
    </Dialog>
  );
}

// Keep the invite out of URLs, global stores, browser history and query caches.
// A link only fills the dialog. The user explicitly starts the network request.
export function useIncomingClone(enabled = true) {
  const [link, setLink] = useState('');
  useEffect(() => {
    if (!enabled || !isTauri()) return;
    let live = true;
    async function read() {
      if (!live || document.querySelector('.clone-roles, .clone-panel')) return;
      try {
        const value = await call<string | null>('sync_clone_link');
        if (live && value) setLink(value);
      } catch {
        /* Only an unlocked main window may consume an invitation. */
      }
    }
    const unlisten = listen('sync-clone-incoming', () => void read());
    const timer = window.setTimeout(() => {
      if (!('__ISLUNE_STORAGE_ADOPTION__' in window)) void read();
    }, 0);
    return () => {
      live = false;
      window.clearTimeout(timer);
      void unlisten.then((remove) => remove()).catch(() => {});
    };
  }, [enabled]);
  return [link, () => setLink('')] as const;
}

export function IncomingClone() {
  const [link, dismiss] = useIncomingClone();
  return link ? <JoinDialog initialLink={link} onClose={dismiss} /> : null;
}
