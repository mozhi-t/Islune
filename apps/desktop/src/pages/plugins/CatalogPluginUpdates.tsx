import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Dialog, DialogFooter, ProgressBar, useReducedUiMotion } from '@islune/ui';
import { ChevronDown } from 'lucide-react';
import { notificationsQuery } from '../../components/NotificationCenter';
import { UpdateDigits } from '../../components/StorageDigits';
import { call, settings } from '../../services/core';
import { flushAll } from '../../services/autosave';
import { useAppStore } from '../../stores/app';
import { pluginPreferencesKey, type PluginPreferences } from './plugin-management';
import './catalog-plugin-updates.css';

interface Changes {
  added: string[];
  fixed: string[];
  other: string[];
}

export interface CatalogUpdate {
  id: string;
  name: string;
  version: string;
  currentVersion: string;
  changes: Changes;
  changesEn?: Changes;
}

type Stage = 'queued' | 'downloading' | 'installing' | 'succeeded' | 'skipped' | 'failed';
interface UpdateItem {
  update: CatalogUpdate;
  stage: Stage;
  progress: number;
  error?: string | null;
}
interface Batch {
  working: boolean;
  items: UpdateItem[];
}

const candidatesKey = ['catalog-plugin-updates'];
const checkInterval = 6 * 60 * 60 * 1000;
const statusKey = ['catalog-plugin-update-status'];
const promptEvent = 'islune-applied-catalog-plugin-check';
const deferKey = 'islune.officialPluginUpdateDeferred';

export function useCatalogPluginUpdates() {
  const native = isTauri();
  const preferences = useQuery({
    queryKey: ['plugin-preferences'],
    queryFn: () => settings.get<PluginPreferences>(pluginPreferencesKey),
    enabled: native,
  });
  return useQuery({
    queryKey: candidatesKey,
    queryFn: async () =>
      (await call<CatalogUpdate[]>('catalog_plugin_updates_check', { manual: false })) ?? [],
    enabled: native && preferences.isSuccess && preferences.data?.autoCheckUpdates !== false,
    staleTime: 10 * 60 * 1000,
    refetchInterval: checkInterval,
    retry: false,
  });
}

export function CheckCatalogPluginUpdatesButton() {
  const notify = useAppStore((state) => state.notify);
  const query = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function check() {
    setBusy(true);
    try {
      const updates =
        (await call<CatalogUpdate[]>('catalog_plugin_updates_check', { manual: true })) ?? [];
      query.setQueryData(candidatesKey, updates);
      if (updates.length) window.dispatchEvent(new Event(promptEvent));
      else notify('目录插件已是最新版本');
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button variant="outline" disabled={!isTauri() || busy} onClick={() => void check()}>
      {busy ? '正在检查…' : '检查更新'}
    </Button>
  );
}

function versionLabel(update: CatalogUpdate) {
  return `v${update.currentVersion} → v${update.version}`;
}

function Changelog({ update }: { update: CatalogUpdate }) {
  const english = /^en(?:-|$)/i.test(document.documentElement.lang);
  const changes = english ? update.changesEn : update.changes;
  if (!changes) return null;
  return (
    <div className="catalog-changelog" lang={english ? 'en' : 'zh-CN'}>
      {(
        [
          ['added', english ? 'Added' : '新增'],
          ['fixed', english ? 'Fixed' : '修复'],
          ['other', english ? 'Other' : '其他'],
        ] as const
      )
        .filter(([group]) => changes[group].length > 0)
        .map(([group, title]) => (
          <section key={group} className={'catalog-changelog-' + group}>
            <h4>{title}</h4>
            <ul>
              {changes[group].map((change, index) => (
                <li key={index}>{change}</li>
              ))}
            </ul>
          </section>
        ))}
    </div>
  );
}

const stages: Record<Stage, string> = {
  queued: '等待更新',
  downloading: '正在下载',
  installing: '正在安装',
  succeeded: '已更新',
  skipped: '已是最新版本或已卸载',
  failed: '更新失败',
};

function UpdateDialog({
  updates,
  batch,
  open,
  result,
  busy,
  warning,
  error,
  start,
  later,
  continueUpdate,
  restart,
}: {
  updates: CatalogUpdate[];
  batch: Batch | null;
  open: boolean;
  result: boolean;
  busy?: boolean;
  warning?: string;
  error?: string;
  start: (retry: boolean) => void;
  later: () => void;
  continueUpdate: () => void;
  restart: () => void;
}) {
  const failed = batch?.items.filter((item) => item.stage === 'failed') ?? [];
  const updatedCount = batch?.items.filter((item) => item.stage === 'succeeded').length ?? 0;
  const succeeded = updatedCount > 0;
  const done = batch !== null && !batch.working;
  const complete = done && (result || failed.length === 0);
  const [remaining, setRemaining] = useState(15);
  const reducedMotion = useReducedUiMotion();
  useEffect(() => {
    if (!open || !complete || !succeeded) return;
    const deadline = Date.now() + 15_000;
    setRemaining(15);
    const timer = window.setInterval(() => {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemaining(seconds);
      if (seconds === 0) {
        window.clearInterval(timer);
        restart();
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [open, complete, succeeded, restart]);

  const title = !batch
    ? '插件需要更新'
    : batch.working
      ? '正在更新插件'
      : failed.length === 0
        ? succeeded
          ? '插件更新成功'
          : '本次无需更新插件'
        : complete && succeeded
          ? '部分插件更新成功'
          : succeeded
            ? '部分插件更新失败'
            : '插件更新失败';

  let description = '更新后需要重启 Islune，可展开查看更新日志。';
  if (batch?.working) {
    description =
      '每个安装包下载完成后会立即校验并安装。单个插件失败时，其余插件会继续更新。请保持 Islune 开启，强制退出可能中断当前安装。';
  } else if (complete && succeeded) {
    const failedSummary = failed.length ? `${failed.length} 个插件更新失败，仍保留原版本。` : '';
    description = `${updatedCount} 个插件已更新，重启后将加载新版。${failedSummary}你可以立即重启，也可以等待按钮倒计时结束后自动重启。`;
  } else if (complete) {
    description = '本次没有安装新版插件，无需重启。';
  } else if (done) {
    description = `${failed.length} 个插件更新失败，原因见下方。重试只处理失败项。${succeeded ? '选择继续后，已更新的插件会在重启后生效，失败的插件保留原版本。' : '关闭后可以继续使用原版本。'}`;
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) later();
      }}
      title={title}
      dismissable={!busy && !batch?.working && !succeeded}
      closeButtonVariant="outline"
      description={description}
    >
      <div className="catalog-update-content" key={title}>
        {warning && (
          <p className="catalog-update-error" role="alert">
            {warning}
          </p>
        )}
        {error && (
          <p className="catalog-update-error" role="alert">
            {error}
          </p>
        )}
        {!batch ? (
          <ul className="catalog-update-list">
            {updates.map((update) => (
              <li key={update.id}>
                <details>
                  <summary>
                    <strong>{update.name}</strong>
                    <span className="catalog-update-version">{versionLabel(update)}</span>
                    <span className="catalog-update-log-label">
                      更新日志 <ChevronDown size={14} aria-hidden="true" />
                    </span>
                  </summary>
                  <Changelog update={update} />
                </details>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="catalog-update-list" aria-label={done ? '插件更新结果' : '插件更新进度'}>
            {batch.items.map(({ update, stage, progress, error: detail }) => (
              <li key={update.id}>
                <div className="catalog-update-row">
                  <strong>{update.name}</strong>
                  {batch.working && stage !== 'failed' && stage !== 'skipped' && (
                    <div
                      className="catalog-update-progress"
                      key={stage === 'succeeded' ? 'installing' : stage}
                    >
                      <ProgressBar
                        className="catalog-update-progressbar"
                        value={progress}
                        aria-label={`${update.name} · ${stages[stage]}`}
                      >
                        <ProgressBar.Track>
                          <ProgressBar.Fill style={{ transform: `scaleX(${progress / 100})` }} />
                        </ProgressBar.Track>
                      </ProgressBar>
                      <span className="catalog-update-percent" aria-hidden="true">
                        {stage !== 'queued' && !reducedMotion ? (
                          <UpdateDigits value={progress} />
                        ) : (
                          progress
                        )}
                        %
                      </span>
                    </div>
                  )}
                </div>
                <div className="catalog-update-meta">
                  <span className="catalog-update-version">{versionLabel(update)}</span>
                  <span className={stage === 'failed' ? 'catalog-update-error' : undefined}>
                    {stages[stage]}
                  </span>
                </div>
                {detail && <p className="catalog-update-error">{detail}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {!batch && (
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={later}>
            稍后更新
          </Button>
          <Button
            variant="outline"
            outlineTone="accent"
            disabled={busy || !updates.length}
            onClick={() => start(false)}
          >
            立即更新
          </Button>
        </DialogFooter>
      )}
      {done && !complete && (
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={succeeded ? continueUpdate : later}>
            {succeeded ? '继续' : '关闭'}
          </Button>
          <Button
            variant="outline"
            outlineTone="accent"
            disabled={busy}
            onClick={() => start(true)}
          >
            重试失败项
          </Button>
        </DialogFooter>
      )}
      {complete && (
        <DialogFooter>
          <Button
            variant="outline"
            outlineTone="accent"
            disabled={busy}
            aria-label={succeeded && remaining > 0 ? `立即重启（${remaining} 秒）` : undefined}
            onClick={succeeded ? restart : later}
          >
            {succeeded ? (
              <span className="catalog-update-restart-label">
                立即重启
                {remaining > 0 && (
                  <span className="catalog-update-countdown" aria-hidden="true">
                    （
                    <span
                      className="catalog-update-countdown-number"
                      data-single-digit={remaining < 10 || undefined}
                    >
                      {remaining}
                    </span>{' '}
                    秒）
                  </span>
                )}
              </span>
            ) : (
              '关闭'
            )}
          </Button>
        </DialogFooter>
      )}
    </Dialog>
  );
}

export function CatalogPluginUpdateController() {
  const muted = useAppStore((s) => s.notificationsMuted);
  const query = useQueryClient();
  const { data, error: checkError } = useCatalogPluginUpdates();
  useEffect(() => {
    if (!checkError) return;
    let cancelled = false;
    const title = '自动检查目录插件更新失败';
    const description = checkError.message;
    // App restarts reset the query timer. Reuse the local inbox to avoid
    // reporting the same failure again during one automatic check interval.
    void query
      .fetchQuery({ ...notificationsQuery, retry: false })
      .catch(() => [])
      .then((notices) => {
        if (cancelled) return;
        const now = Date.now();
        const duplicate = notices?.some((notice) => {
          if (notice.source !== 'Islune' || notice.title !== title || notice.body !== description)
            return false;
          const age = now - Date.parse(notice.createdAt);
          return age >= 0 && age < checkInterval;
        });
        if (!duplicate)
          useAppStore.getState().notify(title, 'error', { temporary: false, description });
      });
    return () => {
      cancelled = true;
    };
  }, [checkError, query]);
  const native = isTauri();
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => call<Batch | null>('catalog_plugin_update_status'),
    enabled: native,
    retry: false,
  });
  const batch = status.data ?? null;
  const updates = useMemo(() => data ?? [], [data]);
  const signature = updates.map(({ id, version }) => id + '@' + version).join('|');
  const [dismissed, setDismissed] = useState('');
  const [manual, setManual] = useState(false);
  const [result, setResult] = useState(false);
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState('');
  const [error, setError] = useState('');
  const restarting = useRef(false);
  const today = new Date().toLocaleDateString('en-CA');
  const deferred = today + '|' + signature;

  useEffect(() => {
    if (!native) return;
    const progress = listen<Batch>('catalog-plugin-update-status', ({ payload }) => {
      query.setQueryData(statusKey, payload);
      if (!payload.working) setWarning('');
    });
    const blocked = listen('catalog-plugin-update-close-blocked', () =>
      setWarning('插件仍在更新，关闭可能中断当前下载或安装。请等更新结束再关闭 Islune。'),
    );
    const prompt = () => {
      setManual(true);
      setDismissed('');
      setError('');
    };
    window.addEventListener(promptEvent, prompt);
    return () => {
      void progress.then((unlisten) => unlisten()).catch(() => {});
      void blocked.then((unlisten) => unlisten()).catch(() => {});
      window.removeEventListener(promptEvent, prompt);
    };
  }, [native, query]);

  const restart = useCallback(() => {
    if (restarting.current) return;
    restarting.current = true;
    setBusy(true);
    setError('');
    void call('catalog_plugin_update_restart').catch((failure: Error) => {
      restarting.current = false;
      setBusy(false);
      setError(`Islune 未能重启。请点击「立即重启」再试一次。${failure.message}`);
    });
  }, []);

  async function start(retry: boolean) {
    setBusy(true);
    setError('');
    setResult(false);
    try {
      await flushAll();
      const previous = query.getQueryData(statusKey);
      const next = await call<Batch>('catalog_plugin_update_start', {
        retry,
        selected: retry ? [] : updates.map(({ id, version }) => ({ id, version })),
      });
      query.setQueryData<Batch | null>(statusKey, (current) =>
        current === previous ? next : current,
      );
      if (!retry) setManual(false);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function later() {
    if (batch?.working || busy) return;
    setManual(false);
    setDismissed(deferred);
    setError('');
    if (signature) localStorage.setItem(deferKey, deferred);
    if (batch) {
      void call('catalog_plugin_update_clear')
        .then(() => query.setQueryData(statusKey, null))
        .catch((failure: Error) => setError(failure.message));
    }
  }

  if (!native) return null;
  const open =
    batch !== null ||
    (updates.length > 0 &&
      (manual ||
        (!muted && dismissed !== deferred && localStorage.getItem(deferKey) !== deferred)));
  return (
    <UpdateDialog
      updates={updates}
      batch={batch}
      open={open}
      result={result}
      busy={busy}
      warning={warning}
      error={error}
      later={later}
      start={(retry) => void start(retry)}
      continueUpdate={() => setResult(true)}
      restart={restart}
    />
  );
}

export type PreviewOutcome = 'success' | 'partial' | 'failure';
const sample: CatalogUpdate[] = [
  {
    id: 'example.preview.library',
    name: '示例资料库',
    version: '1.1.0',
    currentVersion: '1.0.0',
    changes: { added: ['标签可以按名称排序'], fixed: ['恢复历史版本后刷新目录'], other: [] },
  },
  {
    id: 'example.preview.studio',
    name: '示例工作室',
    version: '1.0.1',
    currentVersion: '1.0.0',
    changes: { added: [], fixed: ['保存后保留上次缩放比例'], other: [] },
  },
];

export function CatalogPluginUpdatePreview({
  outcome,
  close,
}: {
  outcome: PreviewOutcome;
  close: () => void;
}) {
  const [batch, setBatch] = useState<Batch | null>(null);
  const [result, setResult] = useState(false);
  const [restarted, setRestarted] = useState(false);
  const restart = useCallback(() => setRestarted(true), []);

  useEffect(() => {
    if (!batch?.working) return;
    const timer = window.setTimeout(() => {
      const index = batch.items.findIndex(
        (item) =>
          item.stage === 'queued' || item.stage === 'downloading' || item.stage === 'installing',
      );
      const item = batch.items[index];
      if (!item) {
        setBatch({ ...batch, working: false });
        return;
      }
      const next = { ...item };
      if (item.stage === 'queued') next.stage = 'downloading';
      else if (item.progress < 100)
        next.progress = Math.min(100, item.progress + (item.stage === 'downloading' ? 17 : 23));
      else if (item.stage === 'downloading') {
        next.stage = 'installing';
        next.progress = 0;
      } else if (
        outcome === 'failure' ||
        (outcome === 'partial' && item.update.id === 'example.preview.studio')
      ) {
        next.stage = 'failed';
        next.error = '预演：安装包下载校验失败';
      } else next.stage = 'succeeded';
      setBatch({
        ...batch,
        items: batch.items.map((entry, position) => (position === index ? next : entry)),
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [batch, outcome]);

  function start(retry: boolean) {
    const queue = (update: CatalogUpdate): UpdateItem => ({
      update,
      stage: 'queued',
      progress: 0,
    });
    setResult(false);
    setBatch({
      working: true,
      items:
        retry && batch
          ? batch.items.map((item) => (item.stage === 'failed' ? queue(item.update) : item))
          : sample.map(queue),
    });
  }

  if (restarted)
    return (
      <Dialog
        open
        title="重启预演完成"
        closeButtonVariant="outline"
        description="正式更新会在这里重新启动 Islune，重启后加载更新过的插件。预演期间，当前应用和插件会继续运行。"
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogFooter>
          <Button variant="outline" outlineTone="accent" onClick={close}>
            完成
          </Button>
        </DialogFooter>
      </Dialog>
    );

  return (
    <UpdateDialog
      updates={sample}
      batch={batch}
      open
      result={result}
      start={start}
      later={close}
      continueUpdate={() => setResult(true)}
      restart={restart}
    />
  );
}
