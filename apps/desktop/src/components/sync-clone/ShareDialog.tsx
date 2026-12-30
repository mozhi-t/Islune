import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogFooter, Input, QRCodeSVG } from '@islune/ui';
import { Check, CheckCircle2, Copy, LoaderCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import { flushAll } from '../../services/autosave';
import { canRetry, share, type Invitation, type ShareStatus } from './protocol';
import { Remaining, useRemaining, VerificationCode } from './PairingStatus';
import { previewCode, previewInvitation } from './preview';

export function ShareDialog({ preview, onClose }: { preview: boolean; onClose: () => void }) {
  const [invite, setInvite] = useState<Invitation>();
  const [status, setStatus] = useState<ShareStatus>({ state: 'waiting' });
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyState, setCopyState] = useState<'done' | 'failed'>();
  const remaining = useRemaining(invite?.expiresAt);
  const live = useRef(false);
  const generation = useRef(0);
  const active = useRef('');
  const polling = useRef(false);
  const locked = useRef(false);
  const done = status.state === 'bound';
  const expired = remaining === 0 && !done;

  function fail(reason: unknown, again: () => void) {
    setError((reason as Error).message);
    setRetry(canRetry(reason) ? () => again : null);
  }

  async function generate() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    setCopyState(undefined);
    setInvite(undefined);
    setStatus({ state: 'waiting' });
    try {
      if (preview) {
        setInvite(previewInvitation(++generation.current));
        return;
      }
      await flushAll();
      if (!live.current) return;
      const next = await share<Invitation>({ action: 'start' });
      if (!live.current) {
        void share({ action: 'cancel', id: next.id }).catch(() => {});
        return;
      }
      active.current = next.id;
      setInvite(next);
    } catch (reason) {
      fail(reason, () => void generate());
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    live.current = true;
    const timer = window.setTimeout(() => void generate(), 0);
    return () => {
      live.current = false;
      window.clearTimeout(timer);
      if (active.current) void share({ action: 'cancel', id: active.current }).catch(() => {});
    };
  }, []);

  async function poll(id: string) {
    if (!live.current || locked.current || polling.current || active.current !== id) return;
    polling.current = true;
    setError('');
    try {
      const next = await share<ShareStatus>({ action: 'poll', id });
      if (active.current !== id || locked.current) return;
      if (next.state === 'bound') {
        active.current = '';
        setInvite(undefined);
      }
      setStatus(next);
    } catch (reason) {
      if (active.current === id && !locked.current) fail(reason, () => void poll(id));
    } finally {
      polling.current = false;
    }
  }

  useEffect(() => {
    if (!invite || done || expired || error || busy) return;
    if (preview) {
      if (status.state !== 'delivering') return;
      const timer = window.setTimeout(() => {
        setStatus({ state: 'bound' });
        setInvite(undefined);
      }, 1800);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setInterval(() => void poll(invite.id), 2200);
    return () => window.clearInterval(timer);
  }, [invite, done, expired, error, busy, preview, status.state]);

  useEffect(() => {
    if (expired) {
      active.current = '';
      setInvite((current) => (current?.link ? { ...current, link: '' } : current));
      setRetry(null);
    }
  }, [expired]);

  async function approve(code: string) {
    if (locked.current) return;
    if (preview) {
      setStatus({ state: 'delivering' });
      return;
    }
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await share<ShareStatus>({ action: 'approve', id: active.current, code });
      setStatus(next);
    } catch (reason) {
      // Check the receipt before retrying a PUT whose response may have been lost.
      fail(reason, () => void poll(active.current));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function close() {
    if (locked.current) return;
    if (!active.current || expired) return onClose();
    locked.current = true;
    setBusy(true);
    try {
      await share({ action: 'cancel', id: active.current });
      active.current = '';
      onClose();
    } catch (reason) {
      if ((reason as { code?: string }).code === 'PAIRING_REVOKE_PENDING') {
        active.current = '';
        setInvite(undefined);
        setError((reason as Error).message);
        setRetry(null);
      } else if (canRetry(reason)) fail(reason, () => void close());
      else onClose();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function copy() {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.link);
      setCopyState('done');
    } catch {
      setCopyState('failed');
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void close();
      }}
      title={preview ? '分享同步配置（预演）' : done ? '设备已绑定' : '分享同步配置'}
      closeButtonVariant="outline"
      dismissable={!busy}
    >
      <div className="clone-panel">
        {remaining !== null && !done && <Remaining seconds={remaining} />}
        {done ? (
          <div className="clone-status" role="status">
            <CheckCircle2 size={42} strokeWidth={1.6} aria-hidden />
            <h3>{preview ? '分享预演完成' : '新设备已接收配置'}</h3>
            <p>
              {preview
                ? '没有绑定真实设备，也没有发送配置或根秘钥。'
                : '链接已失效。新设备将继续首次同步，本机可以照常使用。'}
            </p>
          </div>
        ) : expired ? (
          <p role="alert">同步链接已过期，请重新生成。</p>
        ) : error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : !invite ? (
          <p role="status">正在生成加密邀请…</p>
        ) : status.state === 'approval' ? (
          <VerificationCode source code={status.code} preview={preview} />
        ) : status.state === 'delivering' ? (
          <div className="clone-status" role="status">
            <ShieldCheck size={38} aria-hidden />
            <h3>已授权，等待新设备完成配置</h3>
            <p>
              {preview
                ? '正在模拟新设备接收配置。'
                : '请保持此窗口打开。停止分享后，已接收的配置仍可使用。'}
            </p>
          </div>
        ) : (
          <>
            <div className="clone-link-row">
              <Input
                className="clone-link"
                aria-label="同步链接"
                readOnly
                value={invite.link}
                spellCheck={false}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button variant="outline" onClick={() => void copy()}>
                {copyState === 'done' ? (
                  <Check size={15} aria-hidden />
                ) : (
                  <Copy size={15} aria-hidden />
                )}
                {copyState === 'done' ? '已复制' : '复制链接'}
              </Button>
            </div>
            {copyState === 'failed' && <p role="alert">无法访问剪贴板，请选中上方链接手动复制。</p>}
            <div className="clone-qr">
              <QRCodeSVG
                value={invite.link}
                size={288}
                level="M"
                marginSize={4}
                role="img"
                title="同步配置二维码"
              />
            </div>
            <div className="clone-waiting" role="status">
              <LoaderCircle className="spin" size={15} aria-hidden />
              等待设备连接
            </div>
            <p className="clone-caption">
              {preview
                ? '点击「模拟设备连接」即可预演核对和授权。'
                : '在新设备上扫码或粘贴链接，再回到这里确认授权。请勿转发给他人。'}
            </p>
          </>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={() => void close()}>
          {done ? '完成' : expired || !invite ? '关闭' : '取消分享'}
        </Button>
        {!done &&
          (error && retry && !expired ? (
            <Button variant="outline" outlineTone="accent" onClick={retry} disabled={busy}>
              重试
            </Button>
          ) : status.state === 'approval' && !expired && !error ? (
            <Button variant="primary" onClick={() => void approve(status.code)} busy={busy}>
              允许连接
            </Button>
          ) : status.state !== 'delivering' || expired || error ? (
            <Button
              variant="outline"
              outlineTone="accent"
              onClick={() => void generate()}
              disabled={busy}
            >
              <RefreshCw size={14} aria-hidden />
              重新生成
            </Button>
          ) : null)}
        {preview && invite && status.state === 'waiting' && !expired && (
          <Button
            variant="primary"
            onClick={() => setStatus({ state: 'approval', code: previewCode })}
          >
            模拟设备连接
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
