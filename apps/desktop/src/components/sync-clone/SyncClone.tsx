import { lazy, Suspense, useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { MonitorUp, ScanLine } from 'lucide-react';
import { Button, Dialog } from '@islune/ui';
import { call } from '../../services/core';
import { JoinDialog } from './JoinDialog';

const ShareDialog = lazy(() =>
  import('./ShareDialog').then((module) => ({ default: module.ShareDialog })),
);

export function SyncClone({ canShare, onClose }: { canShare: boolean; onClose: () => void }) {
  const [role, setRole] = useState<'source' | 'target'>();
  if (role === 'source')
    return (
      <Suspense>
        <ShareDialog onClose={onClose} />
      </Suspense>
    );
  if (role === 'target') return <JoinDialog onClose={onClose} />;
  return (
    <Dialog
      open
      title="克隆同步配置"
      closeButtonVariant="outline"
      description="请选择当前设备的身份。连接时，两台设备都需要保持在线。"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <div className="clone-roles">
        <Button
          className="clone-role"
          variant="outline"
          disabled={!canShare}
          onClick={() => setRole('source')}
        >
          <MonitorUp size={40} strokeWidth={1.55} aria-hidden />
          <strong>我是源设备</strong>
          <span>{canShare ? '生成链接和二维码，授权新设备' : '请先配置并验证存储源'}</span>
        </Button>
        <Button className="clone-role" variant="outline" onClick={() => setRole('target')}>
          <ScanLine size={40} strokeWidth={1.55} aria-hidden />
          <strong>我是新设备</strong>
          <span>粘贴链接或扫码，加入已有同步</span>
        </Button>
      </div>
    </Dialog>
  );
}

// Keep the invite out of URLs, global stores, browser history and query caches.
// A link only fills the dialog. The user explicitly starts the network request.
export function IncomingClone() {
  const [link, setLink] = useState('');
  useEffect(() => {
    if (!isTauri()) return;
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
  }, []);
  return link ? <JoinDialog initialLink={link} onClose={() => setLink('')} /> : null;
}
