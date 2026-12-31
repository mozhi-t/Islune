import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogFooter, Field, ProgressBar, Textarea } from '@islune/ui';
import { flushAll } from '../../services/autosave';
import { canRetry, isCloneLink, prefix, receive, stages, type LocalData } from './protocol';
import { QrScanner } from './QrScanner';
import { Remaining, useRemaining, VerificationCode } from './PairingStatus';
import { previewCode, previewInvitation } from './preview';
import type { SetupPreferences } from '../../app/onboarding/setup';

type Screen =
  'input' | 'connecting' | 'waiting' | 'verifying' | 'choose' | 'discard' | 'restarting';
interface RequestSent {
  code: string;
  expiresAt: number;
}

export function JoinDialog({
  initialLink = '',
  firstRun,
  onPreviewSync,
  onClose,
}: {
  initialLink?: string;
  firstRun?: SetupPreferences;
  onPreviewSync?: (choice: LocalData) => void;
  onClose: () => void;
}) {
  const preview = !!onPreviewSync;
  const [link, setLink] = useState(() => (preview ? previewInvitation().link : initialLink));
  const [screen, setScreen] = useState<Screen>('input');
  const [request, setRequest] = useState<RequestSent>();
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const session = useRef('');
  const polling = useRef(false);
  const sending = useRef(false);
  const remaining = useRemaining(request?.expiresAt);
  const busy = screen === 'connecting' || screen === 'verifying' || screen === 'restarting';
  const expired = remaining === 0 && !busy;

  function disconnect() {
    const id = session.current;
    session.current = '';
    if (id) void receive(id, { action: 'cancel' }).catch(() => {});
  }
  useEffect(() => disconnect, []);

  useEffect(() => {
    if (expired) {
      disconnect();
      setRetry(null);
    }
  }, [expired]);

  function restart() {
    disconnect();
    setRequest(undefined);
    setRetry(null);
    setLink(preview ? previewInvitation().link : '');
    setError('');
    setScreen('input');
  }

  function fail(reason: unknown, again: () => void) {
    setError((reason as Error).message);
    setRetry(canRetry(reason) ? () => again : null);
  }

  async function connect() {
    if (preview) {
      setRequest({ code: previewCode, expiresAt: previewInvitation().expiresAt });
      setScreen('waiting');
      return;
    }
    const value = link.trim();
    if (!isCloneLink(value)) {
      setError('请粘贴完整的 Islune 同步链接。');
      setRetry(null);
      return;
    }
    if (sending.current) return;
    sending.current = true;
    const id = (session.current ||= crypto.randomUUID());
    setError('');
    setProgress('正在连接源设备');
    setScreen('connecting');
    try {
      const sent = await receive<RequestSent>(id, { action: 'connect', link: value });
      if (session.current !== id) return;
      setRequest(sent);
      setLink('');
      setScreen('waiting');
    } catch (reason) {
      setScreen('input');
      if (!canRetry(reason)) {
        setLink('');
        disconnect();
      }
      fail(reason, () => void connect());
    } finally {
      sending.current = false;
    }
  }

  async function apply(localData?: LocalData) {
    if (onPreviewSync) {
      if (localData) return onPreviewSync(localData);
      setProgress(stages.connection);
      setScreen('verifying');
      return;
    }
    if (sending.current || !session.current) return;
    sending.current = true;
    setError('');
    setProgress(stages.connection);
    setScreen('verifying');
    try {
      if (!firstRun) await flushAll();
      const result = await receive<{ state: 'choose' | 'restarting' }>(
        session.current,
        { action: 'apply', localData, firstRun },
        setProgress,
      );
      if (result.state === 'choose') {
        setScreen('choose');
      } else {
        session.current = '';
        setProgress(stages.restart);
        setScreen('restarting');
      }
    } catch (reason) {
      setScreen(localData ? 'choose' : 'waiting');
      fail(reason, () => void apply(localData));
    } finally {
      sending.current = false;
    }
  }

  async function check() {
    const id = session.current;
    if (!id || polling.current || sending.current) return;
    polling.current = true;
    setError('');
    try {
      const result = await receive<{ state: 'waiting' | 'authorized' }>(id, { action: 'poll' });
      if (session.current === id && result.state === 'authorized') await apply();
    } catch (reason) {
      if (session.current === id) fail(reason, () => void check());
    } finally {
      polling.current = false;
    }
  }

  useEffect(() => {
    if (preview || screen !== 'waiting' || expired || error) return;
    const timer = window.setInterval(() => void check(), 2200);
    return () => window.clearInterval(timer);
  }, [preview, screen, expired, error]);

  useEffect(() => {
    if (!preview || screen !== 'verifying') return;
    const steps = [stages.bucket, stages.key, stages.checkRoot];
    const timers = steps.map((step, index) =>
      window.setTimeout(() => setProgress(step), 500 * (index + 1)),
    );
    timers.push(
      window.setTimeout(
        () => (firstRun && onPreviewSync ? onPreviewSync('discard') : setScreen('choose')),
        500 * (steps.length + 1),
      ),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [preview, screen]);

  function changeLink(next: string) {
    disconnect();
    setLink(next);
    setError('');
    setRetry(null);
  }
  const choosing = screen === 'choose' || screen === 'discard';
  return (
    <Dialog
      open
      title={(choosing ? '如何处理本地数据？' : '快速配置同步') + (preview ? '（预演）' : '')}
      closeButtonVariant="outline"
      dismissable={!busy}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <div className="clone-panel">
        {remaining !== null && !busy && <Remaining seconds={remaining} />}
        {busy ? (
          <div className="clone-status" role="status">
            <h3>{progress}</h3>
            <ProgressBar aria-label={progress} isIndeterminate>
              <ProgressBar.Track>
                <ProgressBar.Fill />
              </ProgressBar.Track>
            </ProgressBar>
            <p>
              {preview
                ? '正在使用演示数据模拟验证，不会连接真实存储源。'
                : '请保持网络连接。完成验证后，Islune 将重启并自动同步。'}
            </p>
          </div>
        ) : expired ? (
          <p role="alert">同步链接已过期，请在源设备重新生成。</p>
        ) : screen === 'input' ? (
          <>
            <Field label="同步链接">
              <Textarea
                rows={3}
                value={link}
                readOnly={preview}
                placeholder={prefix + '…'}
                maxLength={2048}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(event) => changeLink(event.target.value)}
              />
            </Field>
            {preview ? (
              <p className="clone-caption">
                已填入演示链接。点击「连接源设备」即可预演，无需扫码或使用其他设备。
              </p>
            ) : (
              <>
                <QrScanner onLink={changeLink} disabled={busy} />
                <p className="clone-caption">
                  仅使用自己设备生成的链接。连接后请在源设备核对数字并授权。
                  {firstRun
                    ? '授权后将直接创建数据库并同步。'
                    : '如有本地数据，你可以先选择如何处理。'}
                </p>
              </>
            )}
            <section className="clone-instructions">
              <h3>在原设备上操作</h3>
              <ol>
                <li>打开「设置 → 同步与备份」，确认存储源已验证。</li>
                <li>在「克隆同步配置」旁点击「开始克隆」，选择「我是源设备」。</li>
                <li>复制链接并粘贴到上方，或用本机扫描原设备的二维码。</li>
                <li>点击「连接源设备」，核对两端数字一致后，在原设备点击「允许连接」。</li>
              </ol>
            </section>
          </>
        ) : !error && screen === 'waiting' && request ? (
          <VerificationCode code={request.code} preview={preview} />
        ) : !error && choosing ? (
          <div className="storage-verification-content">
            <h3>{screen === 'discard' ? '确定仅使用云端数据？' : '根秘钥已验证'}</h3>
            <p>
              {screen === 'discard'
                ? '本地独有的记录、附件和插件数据不会合并到新数据库。'
                : '合并会将本地独有的记录和主页布局同步到云端，冲突内容留待你选择。舍弃后将只使用云端数据。'}
            </p>
            <p>
              {preview
                ? '两种选择都使用演示数据，不会重启、换钥或改动本地数据库。'
                : 'Islune 将重启并更换根秘钥。原数据库会保留 7 天，可在「数据管理」中查看。'}
            </p>
          </div>
        ) : null}
        {!expired && error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}
      </div>
      {!busy && (
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          {expired || (error && !retry) ? (
            <Button variant="outline" onClick={restart}>
              使用新链接
            </Button>
          ) : error && retry ? (
            <Button variant="primary" onClick={retry}>
              重试
            </Button>
          ) : screen === 'input' ? (
            <Button variant="primary" disabled={!link.trim()} onClick={() => void connect()}>
              连接源设备
            </Button>
          ) : preview && screen === 'waiting' ? (
            <Button variant="primary" onClick={() => void apply()}>
              模拟授权
            </Button>
          ) : screen === 'choose' ? (
            <>
              <Button variant="outline" outlineTone="danger" onClick={() => setScreen('discard')}>
                舍弃本地数据
              </Button>
              <Button variant="primary" onClick={() => void apply('merge')}>
                合并并同步
              </Button>
            </>
          ) : screen === 'discard' ? (
            <>
              <Button variant="outline" onClick={() => setScreen('choose')}>
                返回
              </Button>
              <Button variant="danger" onClick={() => void apply('discard')}>
                确认舍弃
              </Button>
            </>
          ) : null}
        </DialogFooter>
      )}
    </Dialog>
  );
}
