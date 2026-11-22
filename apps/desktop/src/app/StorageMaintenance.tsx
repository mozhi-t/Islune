import { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Button, useReducedUiMotion, WindowTitleBar } from '@islune/ui';
import { call } from '../services/core';
import { MaintenanceProgress } from './MaintenanceProgress';
import { StorageExitWarning, type StorageOperation } from './StorageExitWarning';
import { prepareStorageParticles } from './storage-particles';

interface MaintenanceStatus {
  kind: StorageOperation;
  step: string;
  percent: number | null;
  phase: 'working' | 'done' | 'retry' | 'failed';
  error: string | null;
  seconds: number | null;
  reduceMotion: boolean;
}

const statusRequest = (completionVisible = false) =>
  call<MaintenanceStatus>('storage_maintenance_status', { completionVisible });
let startup: Promise<[MaintenanceStatus, ArrayBuffer]> | undefined;

export default function StorageMaintenance() {
  const [status, setStatus] = useState<MaintenanceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [settledPercent, setSettledPercent] = useState<number>();
  const [appearance, setAppearance] = useState<'preparing' | 'particles' | 'clear' | 'fade'>(
    'preparing',
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const reducedMotion = useReducedUiMotion() || !!status?.reduceMotion;

  useEffect(() => {
    let alive = true;
    let stop = () => {};
    let timer: number | undefined;

    async function start() {
      startup ??= Promise.all([
        statusRequest(),
        call<ArrayBuffer>('storage_maintenance_frame').catch(() => new ArrayBuffer(0)),
      ]);
      const [initial, bytes] = await startup;
      if (!alive) return;
      setStatus(initial);
      const reduced =
        initial.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches;
      const play =
        !reduced && bytes.byteLength && canvas.current && preview.current
          ? await prepareStorageParticles(canvas.current, preview.current, bytes).catch(() => null)
          : null;
      if (!alive) return;
      startup = undefined;
      setAppearance(play ? 'particles' : 'fade');
      const ready = call('storage_maintenance_ready');
      if (play) {
        stop = play(() => {
          setAppearance('clear');
          void ready.then(update, () => {}).catch(console.error);
        });
      }
      await ready;
      if (alive && !play) await update();

      async function update() {
        if (!alive) return;
        try {
          const next = await statusRequest();
          if (alive) setStatus(next);
        } finally {
          if (alive) timer = window.setTimeout(() => void update().catch(console.error), 180);
        }
      }
    }

    void start().catch((error: Error) => {
      stop();
      if (alive) setError(error.message);
    });
    return () => {
      alive = false;
      window.clearTimeout(timer);
      stop();
    };
  }, []);

  const phase = status?.phase;
  const visible = appearance === 'clear' || appearance === 'fade';
  const completed = phase === 'done' && settledPercent === 100;
  const failed = phase === 'failed' || phase === 'retry';
  useEffect(() => {
    if (visible) {
      heading.current?.focus({ preventScroll: true });
    }
  }, [visible, completed, failed]);

  useEffect(() => {
    if (completed) void statusRequest(true).catch(console.error);
  }, [completed]);

  async function submit(action: 'restart' | 'exit' | 'retry') {
    if (sending) return;
    setError(null);
    setSending(true);
    try {
      if (action === 'retry') {
        await call('storage_maintenance_retry');
        setStatus(await statusRequest());
      } else {
        await call('storage_maintenance_finish', { restart: action === 'restart' });
      }
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setSending(false);
    }
  }

  const title = status?.kind === 'reset' ? '重置' : '迁移';
  const covered = appearance === 'particles' || (appearance === 'preparing' && !error);
  const native = getCurrentWindow();

  return (
    <div className={`storage-maintenance${reducedMotion ? ' reduce-motion' : ''}`}>
      <WindowTitleBar
        title="星序 · 数据维护"
        draggable
        onMinimize={() => void native.minimize().catch(console.error)}
        onClose={() => void native.close().catch(console.error)}
      />
      <main className="storage-maintenance__surface">
        <section
          className="storage-maintenance__content"
          data-appearance={appearance}
          aria-labelledby="storage-maintenance-title"
          inert={covered && !error}
        >
          <h1 id="storage-maintenance-title" ref={heading} tabIndex={-1}>
            {completed
              ? `${title}已完成`
              : failed
                ? `数据${title}未完成`
                : status
                  ? `数据${title}中…`
                  : '数据准备中…'}
          </h1>
          {completed && <p className="storage-maintenance__description">请重启软件以应用更改</p>}
          {failed ? (
            <p className="storage-maintenance__description" role="alert">
              {status?.error}
            </p>
          ) : (
            <MaintenanceProgress
              step={completed ? '已完成' : (status?.step ?? '数据准备中')}
              value={status?.percent ?? undefined}
              visible={visible}
              reducedMotion={reducedMotion}
              onSettled={setSettledPercent}
            />
          )}
          {completed && (
            <div className="storage-maintenance__actions">
              <Button disabled={sending} onClick={() => void submit('exit')}>
                关闭软件
              </Button>
              <Button variant="primary" disabled={sending} onClick={() => void submit('restart')}>
                重新启动软件（{status?.seconds ?? 15} 秒）
              </Button>
            </div>
          )}
          {failed && (
            <div className="storage-maintenance__actions">
              <Button
                variant="primary"
                disabled={sending}
                onClick={() => void submit(phase === 'retry' ? 'retry' : 'restart')}
              >
                {phase === 'retry' ? '重试' : '返回应用'}
              </Button>
            </div>
          )}
          {error && (
            <p className="storage-operation-dialog__error" role="alert">
              {error}
            </p>
          )}
        </section>
      </main>
      {covered && !error && (
        <>
          <canvas className="storage-maintenance__particles" ref={preview} aria-hidden="true" />
          <canvas className="storage-maintenance__particles" ref={canvas} aria-hidden="true" />
        </>
      )}
      <StorageExitWarning />
    </div>
  );
}
